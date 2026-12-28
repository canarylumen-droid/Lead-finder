import { db } from "../db.js";
import { leads, scrapeSessions, type InsertLead } from "../../shared/schema.js";
import { eq, sql } from "drizzle-orm";
import { scraperEvents } from "../events.js";
import { explainRejectedInvestorLead } from "./investor-quality.js";

const LEAD_DEBUG = () => process.env.LEAD_DEBUG === "1";
function leadDebug(msg: string): void {
  if (LEAD_DEBUG()) console.log(`[lead-debug] ${msg}`);
}

export const cancelledSessions = new Set<number>();
export const pausedSessions = new Set<number>();

export interface SessionState {
  leadsCount: number;
  emailCount: number;
  startTime: number;
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

export function emitSessionUpdate(
  sessionId: number,
  state: SessionState,
  status: "running" | "completed" | "failed" | "paused",
): void {
  const elapsed = (Date.now() - state.startTime) / 60_000;
  const lpm = elapsed > 0.05 ? Math.round((state.leadsCount / elapsed) * 10) / 10 : 0;
  scraperEvents.emit("session_update", {
    sessionId,
    leadsCount: state.leadsCount,
    emailCount: state.emailCount,
    status,
    leadsPerMinute: lpm,
    startTime: state.startTime,
  });
}

// ── Normalised dedupe keys ────────────────────────────────────────────────────
// The same VC / business shows up under slightly different spellings across
// sources ("First Round" vs "First Round Capital" vs "firstround.com"), which
// used to create duplicate rows. Everything is lower-cased, stripped of legal
// suffixes and generic firm words, then keyed by name+city, name+firm and site.

const LEGAL_SUFFIX_RE =
  /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|gmbh|plc|bv|nv|srl|ab|oy|as|kg|pte|pty|llp|lp|co|company)\b\.?/gi;

const FIRM_GENERIC_RE =
  /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|gmbh|plc|bv|nv|srl|ab|oy|as|kg|pte|pty|llp|lp|co|company|the|ventures|venture|capital|partners|partner|fund|funds|management|group|holdings|investments|investors|investor|vc)\b\.?/gi;

// Honorifics / credentials that vary between sources for the same person
// ("Dr. Camilla Easter" vs "Camilla Easter").
const HONORIFIC_RE =
  /\b(mrs|mr|ms|miss|prof|sir|dr|phd|mba|jd|llm)\b\.?/gi;

// Strips punctuation/symbols while keeping letters in any script (CJK, Cyrillic,
// accented Latin…) — avoids \p{L} unicode-property escapes for wider target compat.
const NON_ALNUM_RE =
  /[\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007F\u00A0-\u00BF\u2000-\u206F\u2E00-\u2E7F]+/g;

export function normalizeNameKey(name: string | null | undefined): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/['’`]/g, "") // Joe's → joes (apostrophes vanish, not space out)
    .replace(HONORIFIC_RE, " ")
    .replace(LEGAL_SUFFIX_RE, " ")
    .replace(NON_ALNUM_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeFirmKey(name: string | null | undefined): string {
  if (!name) return "";
  const stripped = name
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(FIRM_GENERIC_RE, " ")
    .replace(NON_ALNUM_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || normalizeNameKey(name);
}

// "Global", "Worldwide", "" … are all "no particular city" — investor leads get
// these from search queries and they must not defeat dedupe. For real cities we
// keep only the city itself ("Austin, TX" → "austin") since spellings vary.
const NO_CITY_RE = /^(global|worldwide|anywhere|remote|unknown|none|n\/a|na|-|all)$/i;

export function normalizeCityKey(city: string | null | undefined): string {
  if (!city) return "";
  const first = city.split(",")[0] ?? "";
  const c = first.replace(/\s+/g, " ").trim().toLowerCase();
  return NO_CITY_RE.test(c) ? "" : c;
}

export function websiteHost(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const u = new URL(website.startsWith("http") ? website : `https://${website}`);
    return u.hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

type DedupeInput = {
  name: string;
  city?: string | null;
  firmName?: string | null;
  website?: string | null;
  investorType?: string | null;
  roleTitle?: string | null;
  stages?: string | null;
  sectors?: string | null;
  checkSize?: string | null;
};

/** Investor leads carry one of these; Google Maps business leads never do. */
function isInvestorLead(data: DedupeInput): boolean {
  return Boolean(
    data.investorType || data.roleTitle || data.firmName || data.stages || data.sectors || data.checkSize,
  );
}

/** Stable key for the firm behind an investor lead (person or firm row). */
function investorFirmKey(data: DedupeInput): string | null {
  if (!isInvestorLead(data)) return null;
  return normalizeFirmKey(data.firmName) || normalizeFirmKey(data.name);
}

/** All keys that identify this lead across sessions & sources. */
export function buildLeadDedupeKeys(data: DedupeInput): string[] {
  const normName = normalizeNameKey(data.name);
  if (!normName) return [];
  const normCity = normalizeCityKey(data.city);
  const host = websiteHost(data.website);
  const keys: string[] = [];

  const firmKey = investorFirmKey(data);
  if (firmKey) {
    // Investor lead:
    //  - firm: ONE row per firm, across every source and session
    //  - p:    the same person never appears twice (city-independent, because
    //          investor "cities" are just search-query artifacts)
    //  - site: same firm website = same firm, even under different names
    keys.push(`firm:${firmKey}`);
    keys.push(`p:${normName}|f:${firmKey}`);
    keys.push(`ni:${normName}|c:${normCity}`);
    if (host) keys.push(`site:${host}`);
  } else {
    // Local business lead: same name+city, or same website, = same business.
    keys.push(`nb:${normName}|c:${normCity}`);
    if (host) keys.push(`biz:${host}`);
  }
  return keys;
}

// ── Per-firm representative tracking ─────────────────────────────────────────
// One row per VC / fund / accelerator — never twenty partners of the same firm.
// The rep is the firm's current contact; if it has no email yet we let a later
// (better) contact replace it in place, so we never stack duplicates but still
// end up with the contactable person.
interface FirmRep {
  leadId: number;
  sessionId: number;
  name: string;         // normalised person/firm name of the stored contact
  hasEmail: boolean;
  emailFailed: boolean; // finder already ran for this contact and found nothing
}
const firmReps = new Map<string, FirmRep>();  // `${userId}:${firmKey}` → rep
const leadRepKey = new Map<number, string>(); // leadId → rep key

/** Websites already present in this user's leads (used to skip re-crawls). */
export async function loadKnownLeadHosts(userId: number): Promise<Set<string>> {
  const rows = await db
    .select({ website: leads.website })
    .from(leads)
    .where(eq(leads.userId, userId))
    .catch(() => []);
  const hosts = new Set<string>();
  for (const row of rows) {
    const host = websiteHost(row.website);
    if (host) hosts.add(host);
  }
  return hosts;
}

export async function loadGlobalSeen(userId: number): Promise<Set<string>> {
  const existingRows = await db
    .select({
      id: leads.id,
      sessionId: leads.sessionId,
      name: leads.name,
      city: leads.city,
      firmName: leads.firmName,
      website: leads.website,
      email: leads.email,
      investorType: leads.investorType,
      roleTitle: leads.roleTitle,
      stages: leads.stages,
      sectors: leads.sectors,
      checkSize: leads.checkSize,
    })
    .from(leads)
    .where(eq(leads.userId, userId))
    .catch(
      () =>
        [] as Array<{
          id: number;
          sessionId: number;
          name: string;
          city: string;
          firmName: string | null;
          website: string | null;
          email: string | null;
          investorType: string | null;
          roleTitle: string | null;
          stages: string | null;
          sectors: string | null;
          checkSize: string | null;
        }>,
    );

  const seen = new Set<string>();
  for (const r of existingRows) {
    for (const key of buildLeadDedupeKeys(r)) seen.add(key);

    const firmKey = investorFirmKey(r);
    if (!firmKey) continue;
    const repKey = `${userId}:${firmKey}`;
    const hasEmail = Boolean(r.email);
    const prev = firmReps.get(repKey);
    // Prefer the contact that actually has an email; legacy rows without one are
    // marked failed so a better contact can replace them on the next run.
    if (!prev || (hasEmail && !prev.hasEmail)) {
      firmReps.set(repKey, {
        leadId: r.id,
        sessionId: r.sessionId,
        name: normalizeNameKey(r.name),
        hasEmail,
        emailFailed: !hasEmail,
      });
      leadRepKey.set(r.id, repKey);
    }
  }
  return seen;
}

/** Lead ids whose email was already counted at insert time (email-first save).
 *  Prevents later verification updates from double-counting emailCount. */
const emailCountedLeadIds = new Set<number>();

/** Called when a lead's email lookup came back empty — lets the firm's next
 *  candidate contact replace this one instead of the firm staying stuck. */
export function markLeadEmailFailed(leadId: number): void {
  const repKey = leadRepKey.get(leadId);
  if (!repKey) return;
  const rep = firmReps.get(repKey);
  if (rep && !rep.hasEmail) rep.emailFailed = true;
}

/** Purge in-memory dedupe state for a user after their leads are deleted from
 *  the DB — stale firm reps would otherwise block those firms from ever being
 *  inserted again while the process stays up. */
export function clearInMemoryLeadState(userId: number): void {
  const prefix = `${userId}:`;
  const staleFirmKeys: string[] = [];
  firmReps.forEach((_rep, key) => {
    if (key.startsWith(prefix)) staleFirmKeys.push(key);
  });
  for (const key of staleFirmKeys) firmReps.delete(key);

  const staleLeadIds: number[] = [];
  leadRepKey.forEach((repKey, leadId) => {
    if (repKey.startsWith(prefix)) staleLeadIds.push(leadId);
  });
  for (const leadId of staleLeadIds) leadRepKey.delete(leadId);
  emailCountedLeadIds.clear();
}

export async function insertLeadRecord(
  data: InsertLead,
  sessionId: number,
  state: SessionState,
  globalSeen: Set<string>,
): Promise<number | null> {
  // Email is mandatory across the app: never save/count a lead without an email.
  const email = (data.email || "").trim();
  if (!email || !email.includes("@")) {
    leadDebug(`drop no-email | name=${data.name} | firm=${data.firmName} | web=${data.website}`);
    return null;
  }
  // Central safety net: every source must produce typed, clean, niche-plausible
  // investor leads with a contactable, domain-appropriate address.
  const rejection = isInvestorLead(data) ? explainRejectedInvestorLead(data) : null;
  if (rejection) {
    leadDebug(
      `drop ${rejection} | name=${data.name} | firm=${data.firmName} | type=${data.investorType} | email=${email} | web=${data.website}`,
    );
    return null;
  }
  const keys = buildLeadDedupeKeys(data);
  const firmKey = investorFirmKey(data);
  const repKey = firmKey ? `${data.userId}:${firmKey}` : null;
  // Fast-volume mode: keep the hard safety checks (email/type/niche) and the
  // DB uniqueness constraint, but skip the soft global/firm dedupe guard so
  // every verified person discovered on a firm site can be saved.
  const skipSoftDedupe = process.env.FAST_DUPLICATES === "1";

  // ── One row per firm ───────────────────────────────────────────────────────
  if (repKey && !skipSoftDedupe) {
    const rep = firmReps.get(repKey);
    if (rep) {
      const samePerson = normalizeNameKey(data.name) === rep.name;
      // Keep the stored contact unless this one is clearly better: it has an
      // email, or the stored one's email hunt already failed and this is a
      // different person we haven't tried yet.
      const better =
        !rep.hasEmail && (Boolean(data.email) || (!samePerson && rep.emailFailed));
      if (!better) {
        leadDebug(
          `drop firm-rep-exists | repKey=${repKey} | name=${data.name} | firm=${data.firmName} | email=${email} | rep.leadId=${rep.leadId} rep.session=${rep.sessionId}`,
        );
        return null;
      }

      const { sessionId: _s, userId: _u, id: _i, createdAt: _c, ...fields } = data as any;
      try {
        const updated = await (db.update(leads) as any)
          .set(fields)
          .where(eq(leads.id, rep.leadId))
          .returning({ id: leads.id });
        if (updated?.length) {
          for (const k of keys) globalSeen.add(k);
          firmReps.set(repKey, {
            leadId: rep.leadId,
            sessionId: rep.sessionId,
            name: normalizeNameKey(data.name),
            hasEmail: Boolean(data.email),
            emailFailed: false,
          });
          leadRepKey.set(rep.leadId, repKey);

          if (data.email) {
            emailCountedLeadIds.add(rep.leadId);
            if (rep.sessionId === sessionId) {
              state.emailCount++;
              await db
                .update(scrapeSessions)
                .set({ emailCount: state.emailCount })
                .where(eq(scrapeSessions.id, sessionId))
                .catch(() => {});
              emitSessionUpdate(sessionId, state, "running");
            } else {
              // The email now lives on another session's row — bump its counter.
              await db
                .update(scrapeSessions)
                .set({ emailCount: sql`${scrapeSessions.emailCount} + 1` })
                .where(eq(scrapeSessions.id, rep.sessionId))
                .catch(() => {});
            }
          }
          return rep.leadId;
        }
        // Row vanished (deleted meanwhile) → fall through and insert fresh.
        firmReps.delete(repKey);
      } catch {
        return null;
      }
    }
  }

  const seenHits = skipSoftDedupe ? [] : keys.filter((k) => globalSeen.has(k));
  if (seenHits.length > 0) {
    leadDebug(
      `drop global-seen | keys=${seenHits.join(",")} | name=${data.name} | firm=${data.firmName} | email=${email} | web=${data.website}`,
    );
    return null;
  }

  // Reserve keys BEFORE inserting: queries run in parallel and two of them can
  // discover the same lead at the same time — without this both would pass the
  // seen-check and both would insert.
  for (const k of keys) globalSeen.add(k);

  let insertedId: number | null = null;
  try {
    const rows = await (db.insert(leads) as any)
      .values(data)
      .onConflictDoNothing()
      .returning({ id: leads.id });
    insertedId = rows[0]?.id ?? null;
  } catch (err) {
    leadDebug(`drop db-insert-error | name=${data.name} | firm=${data.firmName} | err=${(err as Error)?.message}`);
    for (const k of keys) globalSeen.delete(k); // let a later attempt retry
    return null;
  }

  if (!insertedId) {
    leadDebug(`drop db-conflict | name=${data.name} | firm=${data.firmName} | keys=${keys.join(",")}`);
    return null; // real conflict — keep keys reserved
  }
  leadDebug(
    `saved id=${insertedId} | name=${data.name} | firm=${data.firmName} | type=${data.investorType} | email=${email} | web=${data.website}`,
  );

  if (repKey) {
    firmReps.set(repKey, {
      leadId: insertedId,
      sessionId,
      name: normalizeNameKey(data.name),
      hasEmail: Boolean(data.email),
      emailFailed: false,
    });
    leadRepKey.set(insertedId, repKey);
  }

  state.leadsCount++;
  if (data.email) {
    state.emailCount++;
    emailCountedLeadIds.add(insertedId);
  }

  await db
    .update(scrapeSessions)
    .set({ leadsCount: state.leadsCount, emailCount: state.emailCount })
    .where(eq(scrapeSessions.id, sessionId))
    .catch(() => {});

  emitSessionUpdate(sessionId, state, "running");
  return insertedId;
}

export async function updateLeadEmail(
  leadId: number,
  sessionId: number,
  state: SessionState,
  email: string,
  verified: boolean,
  emailSource: string,
  emailStatus?: string,
): Promise<void> {
  await db
    .update(leads)
    .set({
      email,
      emailVerified: verified ? 1 : 0,
      emailSource,
      emailStatus: emailStatus ?? (verified ? "mx_verified" : "unverified"),
    })
    .where(eq(leads.id, leadId))
    .catch(() => {});

  // This firm's stored contact is now contactable.
  const repKey = leadRepKey.get(leadId);
  if (repKey) {
    const rep = firmReps.get(repKey);
    if (rep) {
      rep.hasEmail = true;
      rep.emailFailed = false;
    }
  }

  // Only count the email once per lead — email-first inserts already counted it.
  if (!emailCountedLeadIds.has(leadId)) {
    emailCountedLeadIds.add(leadId);
    state.emailCount++;
    await db
      .update(scrapeSessions)
      .set({ emailCount: state.emailCount })
      .where(eq(scrapeSessions.id, sessionId))
      .catch(() => {});
    emitSessionUpdate(sessionId, state, "running");
  } else {
    emitSessionUpdate(sessionId, state, "running");
  }
}

export async function updateLeadPitchForm(
  leadId: number,
  pitchFormUrl: string,
): Promise<void> {
  await db
    .update(leads)
    .set({ hasPitchForm: 1, pitchFormUrl })
    .where(eq(leads.id, leadId))
    .catch(() => {});
}

export async function finalizeSession(
  sessionId: number,
  state: SessionState,
  error?: string,
): Promise<void> {
  const aborted = cancelledSessions.has(sessionId);
  const finalStatus = aborted || error ? "failed" : "completed";
  const finalError = aborted ? "Aborted by user" : error ?? null;

  await db
    .update(scrapeSessions)
    .set({
      status: finalStatus,
      leadsCount: state.leadsCount,
      emailCount: state.emailCount,
      errorMessage: finalError,
      completedAt: new Date(),
    })
    .where(eq(scrapeSessions.id, sessionId))
    .catch(() => {});

  cancelledSessions.delete(sessionId);
  pausedSessions.delete(sessionId);
  emitSessionUpdate(sessionId, state, finalStatus);
}

export async function waitIfPaused(sessionId: number, state: SessionState): Promise<boolean> {
  while (pausedSessions.has(sessionId) && !cancelledSessions.has(sessionId)) {
    emitSessionUpdate(sessionId, state, "paused");
    await sleep(2_000);
  }
  return cancelledSessions.has(sessionId);
}
