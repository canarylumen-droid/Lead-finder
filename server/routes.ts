import { Router, type Request, type Response } from "express";
import {
  createUser, getUserByEmail, verifyPassword,
  createSession, getSessionsByUser, getSession, streamLeadsForCSV,
} from "./storage.js";
import { launchSessionSchema, type SourceType } from "../shared/schema.js";
import { dispatchScrapeSession, cancelledSessions, pausedSessions, clearInMemoryLeadState } from "./scraper/index.js";
import { effectivePlatforms } from "./scraper/platforms.js";
import { scraperEvents } from "./events.js";
import { fetchNfxInvestorLists } from "./scraper/nfx-signal-scraper.js";
import { isAiConfiguredAsync } from "./scraper/ai-enricher.js";
import { verifyEmailAddress, findEmailForBusinessDetailed, hasMXRecord, scoreEmail, classifyEmailType, emailTypeRank, isRelatedDomain, nameFromEmail, firstFromEmail, isValidEmail, isBlockedContactLocal } from "./scraper/email-finder.js";
import { enrichBusinessContact } from "./scraper/contact-enricher.js";
import pLimit from "p-limit";
import { db } from "./db.js";
import { leads, scrapeSessions } from "../shared/schema.js";
import { eq, and, desc, or, ilike, sql, isNotNull, isNull, ne, gt, asc, inArray } from "drizzle-orm";
import { z } from "zod";
import os from "os";
import fs from "node:fs";
import path from "node:path";

export const router = Router();

// ─── Country phone codes ───────────────────────────────────────────────────────
const COUNTRY_CODES: Record<string, string> = {
  "USA": "+1", "Canada": "+1",
  "UK": "+44", "United Kingdom": "+44",
  "Australia": "+61", "New Zealand": "+64",
  "UAE": "+971", "Saudi Arabia": "+966",
  "India": "+91", "Pakistan": "+92", "Bangladesh": "+880",
  "Germany": "+49", "France": "+33", "Italy": "+39", "Spain": "+34",
  "Netherlands": "+31", "Belgium": "+32", "Switzerland": "+41", "Austria": "+43",
  "Sweden": "+46", "Norway": "+47", "Denmark": "+45", "Finland": "+358",
  "Poland": "+48", "Czech Republic": "+420", "Hungary": "+36", "Romania": "+40",
  "Greece": "+30", "Turkey": "+90", "Portugal": "+351", "Ireland": "+353",
  "Singapore": "+65", "Malaysia": "+60", "Philippines": "+63",
  "Thailand": "+66", "Vietnam": "+84", "Indonesia": "+62", "South Korea": "+82",
  "Japan": "+81", "China": "+86",
  "Brazil": "+55", "Mexico": "+52", "Argentina": "+54", "Colombia": "+57",
  "South Africa": "+27", "Nigeria": "+234", "Kenya": "+254", "Egypt": "+20",
};

function formatPhone(raw: string | null, country: string): string {
  if (!raw) return "";
  const p = raw.trim();
  if (!p) return "";
  if (p.startsWith("+")) return p;
  const code = COUNTRY_CODES[country];
  if (!code) return p;
  const digits = p.replace(/^0/, "").replace(/[\s\-().]/g, "");
  return `${code}${digits}`;
}

// ── Health check ──────────────────────────────────────────────────────────────
router.get("/api/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// ── Server IP ─────────────────────────────────────────────────────────────────
let _cachedIp: string | null = null;
router.get("/api/server-ip", async (_req: Request, res: Response) => {
  if (_cachedIp) { res.json({ ip: _cachedIp }); return; }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const r = await fetch("https://api.ipify.org?format=json", { signal: ctrl.signal });
    clearTimeout(t);
    const data = await r.json() as { ip: string };
    _cachedIp = data.ip;
    res.json({ ip: data.ip });
  } catch {
    const nets = os.networkInterfaces();
    let ip = "unknown";
    for (const ifaces of Object.values(nets)) {
      for (const iface of (ifaces ?? [])) {
        if (iface.family === "IPv4" && !iface.internal) { ip = iface.address; break; }
      }
      if (ip !== "unknown") break;
    }
    res.json({ ip });
  }
});

// ── Auth ──────────────────────────────────────────────────────────────────────
const authSchema = z.object({ email: z.string().email(), password: z.string().min(6) });

router.post("/api/auth/register", async (req: Request, res: Response) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ message: "Invalid email or password (min 6 chars)" });
  const { email, password } = parsed.data;
  const existing = await getUserByEmail(email);
  if (existing) return void res.status(409).json({ message: "Email already registered" });
  const user = await createUser(email, password);
  res.json({ user: { id: user.id, email: user.email } });
});

router.post("/api/auth/login", async (req: Request, res: Response) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ message: "Invalid email or password" });
  const { email, password } = parsed.data;
  const user = await getUserByEmail(email);
  if (!user) return void res.status(401).json({ message: "No account with that email" });
  const valid = await verifyPassword(user.passwordHash, password);
  if (!valid) return void res.status(401).json({ message: "Incorrect password" });
  res.json({ user: { id: user.id, email: user.email } });
});

// ── Auth guard ────────────────────────────────────────────────────────────────
function requireUser(req: Request, res: Response): number | null {
  const raw = req.headers["x-user-id"];
  const id  = typeof raw === "string" ? parseInt(raw, 10) : NaN;
  if (isNaN(id)) { res.status(401).json({ message: "Unauthorized" }); return null; }
  return id;
}

// ── Scraper metadata & NFX lists ──────────────────────────────────────────────
router.get("/api/scraper/meta", async (_req: Request, res: Response) => {
  const lists = await fetchNfxInvestorLists().catch(() => []);
  res.json({
    aiConfigured: await isAiConfiguredAsync().catch(() => false),
    nfxListsCount: lists.length,
    nfxLists: lists,
  });
});

// ── Sessions ──────────────────────────────────────────────────────────────────
router.post("/api/sessions", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const parsed = launchSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join("; ");
    return void res.status(400).json({ message: msg });
  }

  const {
    sourceType, niches, businessNiches, cities, countries, cityCountryMap,
    maxReviews, targetVolume, includePhone,
    nfxListSlugs, firmUrls, stages, roles, investorTypes, includeEmailPatterns,
    onlyWithPitchForm, onlyGlobalFounders, verifySmtp, aiEnrich, platforms,
    seedLeads,
  } = parsed.data;

  const effectiveNiches =
    niches.length > 0
      ? niches
      : nfxListSlugs?.length
        ? nfxListSlugs.slice(0, 3)
        : firmUrls?.length
          ? firmUrls.slice(0, 3)
          : investorTypes?.length
            ? investorTypes.slice(0, 3)
            : stages?.length
              ? stages
              : roles?.length
                ? roles
                : [sourceType];

  const effectiveCities = cities.length > 0 ? cities : ["Global"];
  const effectiveCountries = countries.length > 0 ? countries : ["Global"];
  // Persist the actually-effective platforms (primary platform always
  // included, defaults resolved) so session config + UI match the real run.
  const storedPlatforms = effectivePlatforms(sourceType, platforms);
  const extraConfig = {
    nfxListSlugs, firmUrls, stages, roles, investorTypes, businessNiches,
    includeEmailPatterns, onlyWithPitchForm, onlyGlobalFounders, verifySmtp, aiEnrich,
    platforms: storedPlatforms, cityCountryMap,
  };

  const session = await createSession({
    userId,
    sourceType,
    niches: JSON.stringify(effectiveNiches),
    cities: JSON.stringify(effectiveCities),
    country: JSON.stringify(effectiveCountries),
    maxReviews,
    targetVolume,
    includePhone,
    configJson: JSON.stringify(extraConfig),
  });

  // Optional preload: write recovered/existing CSV rows into the new session
  // before the crawler starts, so the session opens with those leads and the
  // target counter starts from the real total instead of zero.
  let initialLeadsCount = 0;
  let initialEmailCount = 0;
  if (seedLeads && seedLeads.length > 0) {
    const seenSeed = new Set<string>();
    const rows = seedLeads
      .filter((s) => s && typeof s.name === "string" && s.name.trim())
      .map((s) => {
        const name = s.name.trim().slice(0, 200);
        const city = (s.city || "Global").slice(0, 120);
        const key = `${name.toLowerCase()}|${city.toLowerCase()}`;
        if (seenSeed.has(key)) return null;
        seenSeed.add(key);
        const email = (s.email || "").trim().toLowerCase() || null;
        return {
          sessionId: session.id,
          userId,
          sourceType: sourceType === "all" ? "web_investors" : sourceType,
          niche: "Preloaded leads",
          city,
          country: (s.country || "Global").slice(0, 120),
          name,
          phone: s.phone || null,
          website: s.website || null,
          email,
          emailVerified: email ? 1 : 0,
          emailSource: s.emailSource || "preloaded_csv",
          emailStatus: s.emailStatus || (email ? "preloaded" : null),
          firmName: s.firmName || null,
          roleTitle: s.roleTitle || null,
          investorType: s.investorType || null,
          stages: s.stages || null,
          sectors: s.sectors || null,
          checkSize: s.checkSize || null,
          linkedinUrl: s.linkedinUrl || null,
          twitterUrl: s.twitterUrl || null,
          bio: s.bio ? `[CSV preload] ${s.bio}` : "[CSV preload]",
        };
      })
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    const inserted: Array<{ email: string | null }> = [];
    for (let i = 0; i < rows.length; i += 50) {
      const out = await db.insert(leads).values(rows.slice(i, i + 50)).onConflictDoNothing().returning({ email: leads.email });
      inserted.push(...out);
    }
    initialLeadsCount = inserted.length;
    initialEmailCount = inserted.filter((r) => Boolean(r.email)).length;
    if (initialLeadsCount > 0) {
      await db.update(scrapeSessions)
        .set({ leadsCount: initialLeadsCount, emailCount: initialEmailCount })
        .where(eq(scrapeSessions.id, session.id));
      console.log(`[api] session=${session.id} preloaded ${initialLeadsCount} leads (${initialEmailCount} emails)`);
    }
  }

  dispatchScrapeSession({
    sessionId: session.id,
    userId,
    sourceType,
    niches,
    businessNiches,
    cities,
    countries,
    cityCountryMap,
    maxReviews,
    targetVolume,
    includePhone: includePhone === 1,
    nfxListSlugs,
    firmUrls,
    stages,
    roles,
    investorTypes,
    includeEmailPatterns,
    onlyWithPitchForm,
    onlyGlobalFounders,
    verifySmtp,
    aiEnrich,
    platforms: storedPlatforms,
    initialLeadsCount,
    initialEmailCount,
  }).catch((err) => console.error(`[scraper] session ${session.id} failed:`, err.message));

  res.status(201).json({ session: formatSession(session) });
});

router.get("/api/sessions", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const sessions = await getSessionsByUser(userId);
  res.json({ sessions: sessions.map(formatSession) });
});

router.get("/api/sessions/:id", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const session = await getSession(parseInt(String(req.params.id), 10));
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });
  res.json({ session: formatSession(session) });
});

// ── Session control: Abort ─────────────────────────────────────────────────────
router.post("/api/sessions/:id/abort", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session   = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });
  if (session.status !== "running") return void res.status(400).json({ message: "Session is not running" });

  cancelledSessions.add(sessionId);
  pausedSessions.delete(sessionId);

  await db
    .update(scrapeSessions)
    .set({ status: "failed", errorMessage: "Aborted by user", completedAt: new Date() })
    .where(eq(scrapeSessions.id, sessionId));

  emitRouteSessionUpdate({ ...session, status: "failed", completedAt: new Date() }, "failed");

  res.json({ ok: true, message: "Session aborting…" });
});

// ── Session control: Pause ────────────────────────────────────────────────────
router.post("/api/sessions/:id/pause", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session   = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });
  if (session.status !== "running") return void res.status(400).json({ message: "Session is not running" });

  pausedSessions.add(sessionId);

  await db
    .update(scrapeSessions)
    .set({ status: "paused" })
    .where(eq(scrapeSessions.id, sessionId));

  emitRouteSessionUpdate({ ...session, status: "paused" }, "paused");

  res.json({ ok: true, message: "Session paused" });
});

// ── Session control: Resume ───────────────────────────────────────────────────
router.post("/api/sessions/:id/resume", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session   = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });

  pausedSessions.delete(sessionId);

  await db
    .update(scrapeSessions)
    .set({ status: "running" })
    .where(eq(scrapeSessions.id, sessionId));

  emitRouteSessionUpdate({ ...session, status: "running" }, "running");

  res.json({ ok: true, message: "Session resumed" });
});

// ── Session control: Restart (re-launch same config as new session) ───────────
router.post("/api/sessions/:id/restart", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const old       = await getSession(sessionId);
  if (!old || old.userId !== userId) return void res.status(404).json({ message: "Not found" });

  const niches        = tryParse<string[]>(old.niches,  []);
  const cities        = tryParse<string[]>(old.cities,  []);
  const countriesRaw  = tryParse<string[] | null>(old.country, null);
  const countries     = Array.isArray(countriesRaw) ? countriesRaw : [old.country];
  const extra         = tryParse(old.configJson ?? "{}", {}) as Record<string, any>;
  const sourceType    = (old.sourceType || "google_maps") as SourceType;
  const effective     = effectivePlatforms(
    sourceType,
    Array.isArray(extra.platforms) ? extra.platforms : [],
  );
  const newExtra      = { ...extra, platforms: effective };

  // Build cityCountryMap from session countries/cities (best-effort)
  const cityCountryMap: Record<string, string> = extra.cityCountryMap ?? {};
  for (const city of cities) {
    if (!cityCountryMap[city]) cityCountryMap[city] = countries[0] ?? "Unknown";
  }

  const newSession = await createSession({
    userId,
    sourceType,
    niches:       old.niches,
    cities:       old.cities,
    country:      old.country,
    maxReviews:   old.maxReviews,
    targetVolume: old.targetVolume,
    includePhone: old.includePhone,
    configJson:   JSON.stringify(newExtra),
  });

  const cleanCities = cities.filter((c) => c !== "Global");
  dispatchScrapeSession({
    sessionId:    newSession.id,
    userId,
    sourceType,
    niches:       sourceType === "google_maps" || sourceType === "all" ? niches : niches.filter((n) => n !== sourceType),
    cities:       sourceType === "google_maps" ? cities : cleanCities,
    countries:    countries.filter((c) => c !== "Global"),
    cityCountryMap,
    businessNiches:     extra.businessNiches,
    maxReviews:   old.maxReviews,
    targetVolume: old.targetVolume,
    includePhone: old.includePhone === 1,
    nfxListSlugs: extra.nfxListSlugs,
    firmUrls:     extra.firmUrls,
    stages:       extra.stages,
    roles:        extra.roles,
    investorTypes: extra.investorTypes,
    includeEmailPatterns: Boolean(extra.includeEmailPatterns),
    onlyWithPitchForm:    Boolean(extra.onlyWithPitchForm),
    onlyGlobalFounders:   Boolean(extra.onlyGlobalFounders),
    verifySmtp:           extra.verifySmtp !== false,
    aiEnrich:             Boolean(extra.aiEnrich),
    platforms:            effective,
  }).catch((err) => console.error(`[scraper] restart session ${newSession.id} failed:`, err.message));

  res.status(201).json({ session: formatSession(newSession) });
});

// ── Continue a finished/failed session in place (no duplicate session) ────────
router.post("/api/sessions/:id/continue", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });
  if (session.status === "running") return void res.status(400).json({ message: "Session is already running" });

  const body = (req.body ?? {}) as {
    niches?: string[];
    investorTypes?: string[];
    stages?: string[];
    platforms?: string[];
    targetVolume?: number;
    firmUrls?: string[];
  };
  const oldNiches = tryParse<string[]>(session.niches, []);
  const niches = Array.isArray(body.niches) && body.niches.length > 0
    ? body.niches.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim())
    : oldNiches;
  const cities = tryParse<string[]>(session.cities, []);
  const countriesRaw = tryParse<string[] | null>(session.country, null);
  const countries = Array.isArray(countriesRaw) ? countriesRaw : [session.country];
  const extra = tryParse(session.configJson ?? "{}", {}) as Record<string, any>;
  const sourceType = (session.sourceType || "web_investors") as SourceType;
  const effective = effectivePlatforms(
    sourceType,
    Array.isArray(body.platforms) && body.platforms.length > 0 ? body.platforms : (Array.isArray(extra.platforms) ? extra.platforms : []),
  );
  const investorTypes = Array.isArray(body.investorTypes) && body.investorTypes.length > 0
    ? body.investorTypes
    : Array.isArray(extra.investorTypes) ? extra.investorTypes : [];
  const stages = Array.isArray(body.stages) && body.stages.length > 0
    ? body.stages
    : Array.isArray(extra.stages) ? extra.stages : [];
  const targetVolume = Math.max(1, Number(body.targetVolume ?? session.targetVolume) || 1200);
  const firmUrls = Array.isArray(body.firmUrls)
    ? body.firmUrls.filter((u) => typeof u === "string" && u.trim()).map((u) => u.trim())
    : Array.isArray(extra.firmUrls) ? extra.firmUrls : [];

  const existing = await db
    .select({ email: leads.email })
    .from(leads)
    .where(and(eq(leads.sessionId, sessionId), eq(leads.userId, userId)));
  const initialLeadsCount = existing.length;
  const initialEmailCount = existing.filter((l) => Boolean(l.email)).length;

  const newExtra = { ...extra, platforms: effective, investorTypes, stages, firmUrls, continuedAt: new Date().toISOString() };
  await db.update(scrapeSessions).set({
    status: targetVolume <= initialLeadsCount ? "completed" : "running",
    leadsCount: initialLeadsCount,
    emailCount: initialEmailCount,
    niches: JSON.stringify(niches),
    targetVolume,
    configJson: JSON.stringify(newExtra),
    errorMessage: null,
    completedAt: targetVolume <= initialLeadsCount ? new Date() : null,
  }).where(eq(scrapeSessions.id, sessionId));

  if (targetVolume <= initialLeadsCount) {
    return void res.json({ session: await getSession(sessionId), message: "Session already has enough leads" });
  }

  cancelledSessions.delete(sessionId);
  pausedSessions.delete(sessionId);

  const cityCountryMap: Record<string, string> = extra.cityCountryMap ?? {};
  for (const city of cities) {
    if (!cityCountryMap[city]) cityCountryMap[city] = countries[0] ?? "Unknown";
  }
  const cleanCities = cities.filter((c) => c !== "Global");

  dispatchScrapeSession({
    sessionId,
    userId,
    sourceType,
    niches: sourceType === "all" ? niches : niches.filter((n) => n !== sourceType),
    cities: sourceType === "google_maps" ? cities : cleanCities,
    countries: countries.filter((c) => c !== "Global"),
    cityCountryMap,
    businessNiches: extra.businessNiches,
    maxReviews: session.maxReviews,
    targetVolume,
    includePhone: session.includePhone === 1,
    nfxListSlugs: extra.nfxListSlugs,
    firmUrls,
    stages,
    roles: extra.roles,
    investorTypes,
    includeEmailPatterns: Boolean(extra.includeEmailPatterns),
    onlyWithPitchForm: Boolean(extra.onlyWithPitchForm),
    onlyGlobalFounders: Boolean(extra.onlyGlobalFounders),
    verifySmtp: extra.verifySmtp !== false,
    aiEnrich: Boolean(extra.aiEnrich),
    platforms: effective,
    initialLeadsCount,
    initialEmailCount,
  }).catch((err) => console.error(`[scraper] continue session ${sessionId} failed:`, err.message));

  res.json({ session: await getSession(sessionId), message: "Session continuing" });
});

// ── Verify all emails in a session (DNS MX + SMTP check, zero AI) ─────────────
router.post("/api/sessions/:id/verify-emails", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });

  const sessionLeads = await db
    .select()
    .from(leads)
    .where(and(eq(leads.sessionId, sessionId), eq(leads.userId, userId), isNotNull(leads.email)));

  // Fast default: syntax + MX/DNS, not a 30s SMTP handshake per address.
  // Pass {"smtp": true} only for a deep deliverability pass.
  const smtpCheck = req.body?.smtp === true || req.query.smtp === "true";
  const limit = pLimit(smtpCheck ? 10 : 25);
  let checked = 0;
  let validCount = 0;
  let smtpVerified = 0;
  let catchAll = 0;
  let invalid = 0;

  await Promise.all(
    sessionLeads.map((l) =>
      limit(async () => {
        if (!l.email) return;
        checked++;
        const email = l.email.toLowerCase();
        const local = email.split("@")[0] ?? "";
        const r = await verifyEmailAddress(email, { smtpCheck });
        const hardInvalid = !isValidEmail(email) || isBlockedContactLocal(local);
        const isValid = r.valid && !hardInvalid;
        const status = hardInvalid ? "invalid" : r.status;
        if (isValid) validCount++;
        else invalid++;
        if (status === "smtp_verified") smtpVerified++;
        if (status === "catch_all") catchAll++;

        await db
          .update(leads)
          .set({ emailVerified: isValid ? 1 : 0, emailStatus: status })
          .where(eq(leads.id, l.id))
          .catch(() => {});
      }),
    ),
  );

  res.json({ checked, valid: validCount, smtpVerified, catchAll, invalid });
});

// ── Email sweep: hunt emails for every lead still missing one ────────────────
// Runs the improved finder (footer + obfuscation + own-domain preference) and
// SMTP-probes named humans / role mailboxes. Department inboxes (info@…) are
// never returned — those rows stay "missing" until a real person turns up.
router.post("/api/leads/email-sweep", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 400), 10) || 400));

  const missing = await db
    .select({ id: leads.id, website: leads.website, genericEmail: leads.genericEmail })
    .from(leads)
    .where(and(
      eq(leads.userId, userId),
      or(isNull(leads.email), eq(leads.email, "")),
      isNotNull(leads.website),
      ne(leads.website, ""),
    ))
    // Random order: without it every call re-samples the same exhausted rows
    // at the head of the heap (rows only rotate on UPDATE), stalling the pass.
    .orderBy(sql`random()`)
    .limit(batchSize);

  const limit = pLimit(25);
  let found = 0;
  let guessed = 0;

  await Promise.all(
    missing.map((l) =>
      limit(async () => {
        const hit = await findEmailForBusinessDetailed(l.website ?? "", { aggressive: true }).catch(() => null);
        if (!hit) return;
        // Keep rule: a personal name mailbox, or any address from the lead's
        // own site domain (their published info@/office@). Role boxes
        // (owner@/manager@) and off-site junk are never stored.
        const hitType = classifyEmailType(hit.email);
        const siteDomain = siteDomainOf(l.website);
        if (hitType === "role") return;
        if (hitType !== "personal" && !isRelatedDomain(emailDomainOf(hit.email), siteDomain)) {
          return;
        }
        const mx = await hasMXRecord(hit.email).catch(() => false);
        found++;
        if (hit.source === "pattern_guess") guessed++;
        await db
          .update(leads)
          .set({
            email: hit.email,
            emailVerified: mx ? 1 : 0,
            emailStatus: mx ? "mx_verified" : "unverified",
            emailSource: hit.source,
            emailType: classifyEmailType(hit.email),
          })
          .where(eq(leads.id, l.id))
          .catch(() => {});
      }),
    ),
  );

  res.json({ processed: missing.length, found, guessed });
});

// ── Email upgrade: swap generic info@-style inboxes for real people ──────────// Re-hunts the sites of leads whose email is a generic department inbox or a
// pattern guess, and replaces it ONLY when the new address scores higher
// (first.last@ / owner@ beats info@). Never downgrades, never invents people —
// personal guesses must pass a hard SMTP acceptance.
const GENERIC_EMAIL_LOCALS = [
  "info", "contact", "office", "sales", "hello", "hi", "enquiries", "enquiry",
  "admin", "reception", "help", "support", "team", "service", "services",
  "booking", "bookings", "billing", "accounts", "quote", "quotes", "orders",
  "marketing", "inbound", "dispatch", "claims", "appointments", "business",
  "ops", "operations", "customer", "customers", "feedback", "webmaster",
];

router.post("/api/leads/email-upgrade", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 300), 10) || 300));

  const rows = await db
    .select({ id: leads.id, website: leads.website, email: leads.email })
    .from(leads)
    .where(and(
      eq(leads.userId, userId),
      isNotNull(leads.website),
      ne(leads.website, ""),
      isNotNull(leads.email),
      or(
        eq(leads.emailSource, "pattern_guess"),
        ...GENERIC_EMAIL_LOCALS.map((p) => ilike(leads.email, `${p}@%`)),
      ),
    ))
    // Random order — same stall fix as email-sweep: walk the whole matching
    // set across rounds instead of re-reading the same exhausted first-N rows.
    .orderBy(sql`random()`)
    .limit(batchSize);

  const limit = pLimit(25);
  let upgraded = 0;

  await Promise.all(
    rows.map((l) =>
      limit(async () => {
        if (!l.email || !l.website) return;
        const hit = await findEmailForBusinessDetailed(l.website, { aggressive: true }).catch(() => null);
        if (!hit || hit.email === l.email) return;
        if (classifyEmailType(hit.email) === "role") return; // never introduce owner@
        if (scoreEmail(hit.email) <= scoreEmail(l.email)) return; // only upgrade
        const mx = await hasMXRecord(hit.email).catch(() => false);
        upgraded++;
        await db
          .update(leads)
          .set({
            email: hit.email,
            emailVerified: mx ? 1 : 0,
            emailStatus: mx ? "mx_verified" : "unverified",
            emailSource: hit.source,
            emailType: classifyEmailType(hit.email),
          })
          .where(eq(leads.id, l.id))
          .catch(() => {});
      }),
    ),
  );

  res.json({ processed: rows.length, upgraded });
});

// ── Restore archived site emails + drop off-site junk ────────────────────────
// Keep rule for the Email column: an address survives only when it is a real
// person's name mailbox (james@ / james.smith@) OR it belongs to the lead's
// own website domain (info@theirsite.com — the email printed on their site).
// Everything else — directory addresses, off-domain generic boxes — is
// removed. When the current email fails the rule the archived copy in
// generic_email is promoted back; when both survive, the better one leads
// and the other stays archived. Cursor-driven: loop until processed === 0.
function emailDomainOf(email: string): string | null {
  return email.split("@")[1]?.toLowerCase() ?? null;
}

function siteDomainOf(website: string | null): string | null {
  if (!website) return null;
  try {
    return new URL(website.includes("://") ? website : `https://${website}`).hostname;
  } catch {
    return null;
  }
}

router.post("/api/leads/restore-generic-emails", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 1000), 10) || 1000));
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;

  const conds = [
    eq(leads.userId, userId),
    or(isNotNull(leads.email), isNotNull(leads.genericEmail)),
  ];
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({
      id: leads.id,
      website: leads.website,
      email: leads.email,
      emailType: leads.emailType,
      genericEmail: leads.genericEmail,
    })
    .from(leads)
    .where(and(...conds))
    .orderBy(asc(leads.id))
    .limit(batchSize);

  const limit = pLimit(20);
  let scanned = 0;
  let restored = 0;
  let promoted = 0;
  let removed = 0;

  await Promise.all(
    rows.map((row) =>
      limit(async () => {
        scanned++;
        const siteDomain = siteDomainOf(row.website);
        const survives = (addr: string): boolean => {
          const type = classifyEmailType(addr);
          if (type === "personal") return true;
          if (type === "role") return false; // owner@/manager@ never survive
          return isRelatedDomain(emailDomainOf(addr), siteDomain);
        };

        const emailLives = !!row.email && survives(row.email);
        const archiveLives = !!row.genericEmail && survives(row.genericEmail);

        const updates: Record<string, unknown> = {};

        if (emailLives && (!archiveLives || emailTypeRank(row.email!) >= emailTypeRank(row.genericEmail!))) {
          // Current email survives and outranks (or ties with) the archive.
          if (row.genericEmail && !archiveLives) {
            updates.genericEmail = null; // off-site junk in the archive — drop it
            removed++;
          }
        } else if (archiveLives) {
          // The archived site/personal address leads now — promote it.
          const promoted_email = row.genericEmail!;
          const mx = await hasMXRecord(promoted_email).catch(() => false);
          updates.email = promoted_email;
          updates.emailType = classifyEmailType(promoted_email);
          updates.emailVerified = mx ? 1 : 0;
          updates.emailStatus = mx ? "mx_verified" : "unverified";
          updates.emailSource = "website_scraped";
          // A surviving old email moves into the archive; a failing one is dropped.
          updates.genericEmail = emailLives ? row.email : null;
          promoted++;
          if (!emailLives && row.email) removed++;
        } else {
          // Nothing survives the keep rule — clear both columns.
          if (row.email) {
            updates.email = null;
            updates.emailType = null;
            updates.emailVerified = 0;
            updates.emailStatus = null;
            removed++;
          }
          if (row.genericEmail) {
            updates.genericEmail = null;
            removed++;
          }
        }

        if (Object.keys(updates).length > 0) {
          if (updates.email && updates.email !== row.email) restored++;
          await db
            .update(leads)
            .set(updates)
            .where(eq(leads.id, row.id))
            .catch(() => {});
        }
      }),
    ),
  );

  res.json({
    processed: scanned,
    restored,
    promoted,
    removed,
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── Delete every lead that has no email ──────────────────────────────────────
// Final cleanup after the keep rule: a lead either has a usable address
// (personal name mailbox or its own site's) or it is not worth exporting.
// Cursor-driven and idempotent: loop until processed === 0.
router.post("/api/leads/delete-no-email", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 1000), 10) || 1000));
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;

  const conds = [
    eq(leads.userId, userId),
    or(isNull(leads.email), eq(leads.email, "")),
  ];
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(...conds))
    .orderBy(asc(leads.id))
    .limit(batchSize);

  const ids = rows.map((r) => r.id);
  let deleted = 0;
  if (ids.length > 0) {
    await db
      .delete(leads)
      .where(inArray(leads.id, ids))
      .returning({ id: leads.id })
      .then((out) => { deleted = out.length; })
      .catch(() => {});
  }

  res.json({
    processed: rows.length,
    deleted,
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── Delete leads whose email is proven fake (port-25 verdict) ────────────────
// Only removes addresses the MX actually condemned: RCPT TO answered 5xx, or
// the domain authoritatively publishes no mail exchanger. Statuses that mean
// "couldn't check" — unverified (DNS hiccup) and mx_verified (port 25
// unreachable from here) — are NOT proof of a fake address and are kept.
// Cursor-driven: loop until processed === 0.
router.post("/api/leads/delete-invalid-emails", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 1000), 10) || 1000));
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;

  const conds = [
    eq(leads.userId, userId),
    eq(leads.emailStatus, "invalid"),
  ];
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(...conds))
    .orderBy(asc(leads.id))
    .limit(batchSize);

  const ids = rows.map((r) => r.id);
  let deleted = 0;
  if (ids.length > 0) {
    await db
      .delete(leads)
      .where(inArray(leads.id, ids))
      .returning({ id: leads.id })
      .then((out) => { deleted = out.length; })
      .catch(() => {});
  }

  res.json({
    processed: rows.length,
    deleted,
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── SMTP-verify every stored email (can the mailbox actually receive?) ────────
// Connects to the domain's MX server over port 25 and asks it (RCPT TO)
// whether THIS mailbox accepts mail:
//   smtp_verified — the MX confirmed the exact mailbox
//   catch_all     — the domain accepts everything (deliverable, not personal)
//   invalid       — the MX rejected it (5xx), or the domain authoritatively
//                   publishes no mail exchanger at all
//   mx_verified   — port 25 unreachable from here, only the MX record confirmed
//   unverified    — DNS could not answer (timeout/throttling) → retry later,
//                   NEVER treated as invalid
// Writes emailVerified/emailStatus per lead. Cursor-driven: loop until
// processed === 0. Pass `only: "unverified"` to recheck just the rows whose
// last DNS lookup failed or whose port-25 probe was unreachable.
router.post("/api/leads/verify-emails", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 400), 10) || 400));
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;
  const onlyUnverified = req.body?.only === "unverified";

  const conds = [
    eq(leads.userId, userId),
    isNotNull(leads.email),
    ne(leads.email, ""),
  ];
  if (onlyUnverified) {
    const recheck = or(
      isNull(leads.emailStatus),
      eq(leads.emailStatus, "unverified"),
      eq(leads.emailStatus, "mx_verified"),
    );
    if (recheck) conds.push(recheck);
  }
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({ id: leads.id, email: leads.email })
    .from(leads)
    .where(and(...conds))
    .orderBy(asc(leads.id))
    .limit(batchSize);

  const limit = pLimit(15);
  let smtpVerified = 0;
  let catchAll = 0;
  let invalid = 0;
  let mxOnly = 0;
  let unknown = 0;

  await Promise.all(
    rows.map((row) =>
      limit(async () => {
        if (!row.email) return;
        const r = await verifyEmailAddress(row.email, { smtpCheck: true }).catch(() => null);
        if (!r) return;
        if (r.status === "smtp_verified") smtpVerified++;
        else if (r.status === "catch_all") catchAll++;
        else if (r.status === "invalid") invalid++;
        else if (r.status === "unverified") unknown++;
        else mxOnly++;

        await db
          .update(leads)
          .set({ emailVerified: r.valid ? 1 : 0, emailStatus: r.status })
          .where(eq(leads.id, row.id))
          .catch(() => {});
      }),
    ),
  );

  res.json({
    processed: rows.length,
    smtpVerified,
    catchAll,
    invalid,
    mxOnly,
    unknown,
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── Derive contact names from stored name mailboxes ─────────────────────────
// The Email column only ever holds a person-name mailbox (james@ /
// james.smith@), so every stored address that lacks a Contact Person can yield
// one without crawling anything: john.smith@ → "John Smith", james@ → "James".
// Closes the gap between "emails found" and "people named". Cursor-driven and
// idempotent: loop until processed === 0.
router.post("/api/leads/names-from-emails", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(5000, Math.max(50, parseInt(String(req.body?.batchSize ?? 1000), 10) || 1000));
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;

  const conds = [
    eq(leads.userId, userId),
    or(isNull(leads.contactName), eq(leads.contactName, "")),
    isNotNull(leads.email),
    ne(leads.email, ""),
  ];
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({ id: leads.id, email: leads.email, emailType: leads.emailType })
    .from(leads)
    .where(and(...conds))
    .orderBy(asc(leads.id))
    .limit(batchSize);

  let scanned = 0;
  let named = 0;

  for (const row of rows) {
    scanned++;
    if (!row.email) continue;
    // Only a personal (name-shaped) mailbox may become a person's name —
    // dept/role/generic addresses never reached this endpoint's Email column,
    // but classify anyway so legacy rows stay safe.
    const type = row.emailType ?? classifyEmailType(row.email);
    if (type !== "personal") continue;
    const name = nameFromEmail(row.email) ?? firstFromEmail(row.email);
    if (!name) continue;
    const ok = await db
      .update(leads)
      .set({ contactName: name })
      .where(eq(leads.id, row.id))
      .then(() => true)
      .catch(() => false);
    if (ok) named++;
  }

  res.json({
    processed: scanned,
    named,
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── People-first contact enrichment ──────────────────────────────────────────
// Scans each lead's website once for the owner/founder's real name + role, a
// direct phone, founding year / years in business, and the most personal email
// available. Generic info@ inboxes are only kept when no named mailbox exists.
// Rows are marked with contact_enriched_at so repeated runs don't redo work.
router.post("/api/leads/contact-enrich", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const batchSize = Math.min(2000, Math.max(10, parseInt(String(req.body?.batchSize ?? 250), 10) || 250));
  const force = req.body?.force === true;
  const requestedSessionId = parseInt(String(req.body?.sessionId ?? ""), 10);
  const sessionId = Number.isFinite(requestedSessionId) ? requestedSessionId : null;

  // Targeted backfill: only touch rows where `missing` is still empty, and walk
  // them with an id cursor (`afterId`) so a caller can loop until processed=0
  // without ever re-reading a row it already attempted.
  //   "empty" = no name, no phone, no founding year and no email at all.
  const missing = String(req.body?.missing ?? "").trim();
  const hasCursor = req.body?.afterId !== undefined && req.body?.afterId !== null;
  const afterIdRaw = parseInt(String(req.body?.afterId ?? "0"), 10);
  const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;
  const MISSING_COLUMNS: Record<string, ReturnType<typeof isNull>> = {
    contactName: isNull(leads.contactName),
    contactPhone: isNull(leads.contactPhone),
    businessStarted: isNull(leads.businessStarted),
    email: or(isNull(leads.email), eq(leads.email, ""))!,
    empty: and(
      isNull(leads.contactName),
      isNull(leads.contactPhone),
      isNull(leads.businessStarted),
      isNull(leads.email),
    )!,
  };

  const conds = [
    eq(leads.userId, userId),
    isNotNull(leads.website),
    ne(leads.website, ""),
  ];
  if (sessionId !== null) conds.push(eq(leads.sessionId, sessionId));
  if (!force) conds.push(isNull(leads.contactEnrichedAt));
  if (MISSING_COLUMNS[missing]) conds.push(MISSING_COLUMNS[missing]);
  if (hasCursor) conds.push(gt(leads.id, afterId));

  const rows = await db
    .select({
      id: leads.id,
      website: leads.website,
      name: leads.name,
      phone: leads.phone,
      email: leads.email,
      emailType: leads.emailType,
      genericEmail: leads.genericEmail,
    })
    .from(leads)
    .where(and(...conds))
    // Cursor mode pages strictly forward through ids (never repeats a row);
    // otherwise random order walks the whole matching set across rounds.
    .orderBy(hasCursor ? asc(leads.id) : sql`random()`)
    .limit(batchSize);

  const limit = pLimit(20);
  let processed = 0;
  let people = 0;
  let directPhones = 0;
  let founded = 0;
  let emails = 0;

  await Promise.all(
    rows.map((lead) =>
      limit(async () => {
        processed++;
        const enrichment = await enrichBusinessContact(lead.website ?? "", {
          businessName: lead.name,
          businessPhone: lead.phone,
          allowEmailGuess: true,
        }).catch(() => null);

        const updates: Record<string, unknown> = { contactEnrichedAt: new Date() };

        if (enrichment) {
          if (enrichment.contactName) {
            updates.contactName = enrichment.contactName;
            people++;
          }
          if (enrichment.contactRole) updates.contactRole = enrichment.contactRole;
          if (enrichment.contactPhone) {
            updates.contactPhone = enrichment.contactPhone;
            directPhones++;
          }
          if (enrichment.businessStarted) {
            updates.businessStarted = enrichment.businessStarted;
            founded++;
          }
          if (enrichment.yearsInBusiness !== null) {
            updates.yearsInBusiness = enrichment.yearsInBusiness;
          }

          const currentType =
            lead.emailType ??
            (lead.email ? classifyEmailType(lead.email) : null);

          // The site's own email is kept — corporate inboxes included — but a
          // person-name mailbox always wins. Replacement only happens on a
          // strict upgrade (ties broken by score); a displaced site address
          // moves to generic_email so nothing the site published is lost.
          // Role boxes (owner@/manager@) rank below "nothing": they are never
          // stored and any stored one is displaced on sight.
          if (enrichment.email) {
            const rankOf = (addr: string | null): number => {
              if (!addr) return -1;
              return classifyEmailType(addr) === "role" ? -1 : emailTypeRank(addr);
            };
            const newRank = rankOf(enrichment.email);
            const oldRank = rankOf(lead.email);
            const better =
              newRank >= 0 &&
              enrichment.email !== lead.email &&
              (newRank > oldRank ||
                (newRank === oldRank &&
                  !!lead.email &&
                  scoreEmail(enrichment.email) > scoreEmail(lead.email)));

            if (better) {
              if (lead.email && oldRank >= 0 && oldRank < 3 && !lead.genericEmail) {
                updates.genericEmail = lead.email;
              }
              const mx = await hasMXRecord(enrichment.email).catch(() => false);
              updates.email = enrichment.email;
              updates.emailVerified = mx ? 1 : 0;
              updates.emailStatus = mx ? "mx_verified" : "unverified";
              updates.emailSource = enrichment.emailSource;
              updates.emailType = enrichment.emailType;
              emails++;
            } else if (lead.email && !lead.emailType && updates.email === undefined) {
              updates.emailType = currentType;
            }
          } else if (lead.email && !lead.emailType && updates.email === undefined) {
            updates.emailType = currentType;
          }
        }

        await db
          .update(leads)
          .set(updates)
          .where(eq(leads.id, lead.id))
          .catch(() => {});
      }),
    ),
  );

  res.json({
    processed,
    people,
    directPhones,
    founded,
    emails,
    // Cursor position for the next call (pass the same `afterId` key back).
    lastId: rows.length > 0 ? rows[rows.length - 1].id : afterId,
  });
});

// ── Paginated leads (session-specific) ────────────────────────────────────────
router.get("/api/sessions/:id/leads", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const sessionId = parseInt(String(req.params.id), 10);
  const session   = await getSession(sessionId);
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });

  const page  = Math.max(1, parseInt(String(req.query.page  ?? "1"),  10));
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "50"), 10)));
  const pitchFormOnly = req.query.pitchFormOnly === "true";
  const hasEmailOnly  = req.query.hasEmail === "true";
  const contactOnly   = req.query.contactOnly === "true";
  const investorType  = String(req.query.investorType ?? "").trim();
  const geoFocus      = String(req.query.geoFocus ?? "").trim();

  const conds = [eq(leads.sessionId, sessionId), eq(leads.userId, userId)];
  if (pitchFormOnly) conds.push(eq(leads.hasPitchForm, 1));
  if (hasEmailOnly) conds.push(isNotNull(leads.email), ne(leads.email, ""));
  if (contactOnly) {
    conds.push(
      or(
        isNotNull(leads.contactName),
        isNotNull(leads.contactPhone),
        isNotNull(leads.roleTitle),
      )!,
    );
  }
  if (investorType) conds.push(ilike(leads.investorType, `%${investorType}%`));
  if (geoFocus === "global") conds.push(eq(leads.geoFocus, "global"));
  else if (geoFocus === "regional") conds.push(eq(leads.geoFocus, "regional"));
  else if (geoFocus === "unknown") conds.push(or(isNull(leads.geoFocus), eq(leads.geoFocus, "unknown"))!);
  const where = and(...conds);

  const [rows, cnt] = await Promise.all([
    db.select().from(leads)
      .where(where)
      .orderBy(desc(leads.scrapedAt))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: sql<number>`cast(count(*) as int)` })
      .from(leads)
      .where(where),
  ]);

  res.json({ leads: rows, page, limit, total: cnt[0]?.total ?? 0 });
});

// ── Aggregate stats for user (KPIs) ───────────────────────────────────────────
router.get("/api/stats", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const sidRaw = Number(req.query.sessionId);
  const sid = Number.isFinite(sidRaw) && sidRaw > 0 ? Math.floor(sidRaw) : null;
  const baseFilter = sid ? and(eq(leads.userId, userId), eq(leads.sessionId, sid)) : eq(leads.userId, userId);

  const [row] = await db
    .select({
      totalLeads:     sql<number>`cast(count(*) as int)`,
      totalEmails:    sql<number>`cast(count(${leads.email}) as int)`,
      genericInboxes: sql<number>`cast(count(${leads.genericEmail}) as int)`,
      totalPhones:    sql<number>`cast(count(${leads.phone}) as int)`,
      verifiedEmails: sql<number>`cast(coalesce(sum(case when ${leads.emailVerified} = 1 then 1 else 0 end), 0) as int)`,
      totalReviews:   sql<number>`cast(coalesce(sum(${leads.reviewsCount}), 0) as int)`,
      avgReviews:     sql<number>`cast(coalesce(round(avg(${leads.reviewsCount})::numeric, 1), 0) as float)`,
      withWebsite:    sql<number>`cast(count(${leads.website}) as int)`,
      withMapsUrl:    sql<number>`cast(count(${leads.mapsUrl}) as int)`,
      peopleNamed:    sql<number>`cast(count(${leads.contactName}) as int)`,
      directPhones:   sql<number>`cast(count(${leads.contactPhone}) as int)`,
      withFounded:    sql<number>`cast(count(${leads.businessStarted}) as int)`,
      enriched:       sql<number>`cast(count(${leads.contactEnrichedAt}) as int)`,
      missingName:    sql<number>`cast(coalesce(sum(case when ${leads.contactName} is null then 1 else 0 end), 0) as int)`,
      missingPhone:   sql<number>`cast(coalesce(sum(case when ${leads.contactPhone} is null then 1 else 0 end), 0) as int)`,
      missingAge:     sql<number>`cast(coalesce(sum(case when ${leads.businessStarted} is null then 1 else 0 end), 0) as int)`,
    })
    .from(leads)
    .where(baseFilter);

  res.json(row ?? {
    totalLeads: 0, totalEmails: 0, genericInboxes: 0, totalPhones: 0, verifiedEmails: 0,
    totalReviews: 0, avgReviews: 0, withWebsite: 0, withMapsUrl: 0,
    peopleNamed: 0, directPhones: 0, withFounded: 0,
    enriched: 0, missingName: 0, missingPhone: 0, missingAge: 0,
  });
});

// ── Lead search ───────────────────────────────────────────────────────────────
router.get("/api/leads/search", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const q     = String(req.query.q ?? "").trim();
  const page  = Math.max(1, parseInt(String(req.query.page  ?? "1"), 10));
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "50"), 10)));

  if (!q || q.length < 2) return void res.json({ leads: [], total: 0, q });

  const filter = and(
    eq(leads.userId, userId),
    or(
      ilike(leads.name,         `%${q}%`),
      ilike(leads.contactName,  `%${q}%`),
      ilike(leads.contactRole,  `%${q}%`),
      ilike(leads.contactPhone, `%${q}%`),
      ilike(leads.niche,        `%${q}%`),
      ilike(leads.city,         `%${q}%`),
      ilike(leads.email,        `%${q}%`),
      ilike(leads.phone,        `%${q}%`),
      ilike(leads.address,      `%${q}%`),
      ilike(leads.firmName,     `%${q}%`),
      ilike(leads.roleTitle,    `%${q}%`),
      ilike(leads.sectors,      `%${q}%`),
      ilike(leads.stages,       `%${q}%`),
      ilike(leads.investorType, `%${q}%`),
      ilike(leads.bio,          `%${q}%`),
    ),
  );

  const [rows, cnt] = await Promise.all([
    db.select().from(leads).where(filter).orderBy(desc(leads.scrapedAt)).limit(limit).offset((page - 1) * limit),
    db.select({ total: sql<number>`cast(count(*) as int)` }).from(leads).where(filter),
  ]);

  res.json({ leads: rows, total: cnt[0]?.total ?? 0, q });
});

// ── CSV download (single session) ─────────────────────────────────────────────
router.get("/api/sessions/:id/download", async (req: Request, res: Response) => {
  const userId  = requireUser(req, res);
  if (!userId) return;
  const session = await getSession(parseInt(String(req.params.id), 10));
  if (!session || session.userId !== userId) return void res.status(404).json({ message: "Not found" });

  const emailOnly = req.query.emailOnly === "true";
  const pitchFormOnly = req.query.pitchFormOnly === "true";
  const allLeads  = await streamLeadsForCSV(session.id, userId, emailOnly, pitchFormOnly);
  const niches    = tryParse(session.niches, [] as string[]);
  const tag       = `${emailOnly ? "emails_only_" : ""}${pitchFormOnly ? "pitch_forms_" : ""}`;
  const filename  = `${tag}leads_${(niches[0] ?? "data").replace(/\s+/g, "_")}_${session.id}_${new Date().toISOString().slice(0, 10)}.csv`;

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(buildCSV(allLeads));
});

// ── CSV export (all leads for user) ───────────────────────────────────────────
router.get("/api/leads/export", async (req: Request, res: Response) => {
  const userId    = requireUser(req, res);
  if (!userId) return;
  const emailOnly = req.query.emailOnly === "true";

  const where = emailOnly
    ? and(eq(leads.userId, userId), isNotNull(leads.email), ne(leads.email, ""))
    : eq(leads.userId, userId);

  const allLeads = await db.select().from(leads).where(where).orderBy(desc(leads.scrapedAt));

  if (allLeads.length === 0) return void res.status(404).json({ message: "No leads found" });

  const tag      = emailOnly ? "emails_only_" : "";
  const filename = `${tag}all_leads_${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(buildCSV(allLeads));
});

// ── Delete all data for the current user (leads + session history) ────────────
// DELETE /api/leads            → wipes leads and sessions
// DELETE /api/leads?keepSessions=true → wipes leads only
router.delete("/api/leads", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  try {
    // Never lose removed rows again: archive a full JSON copy before the
    // destructive delete. This is cheap and makes "restore my leads" possible.
    const [leadRowsToArchive, sessionRowsToArchive] = await Promise.all([
      db.select().from(leads).where(eq(leads.userId, userId)),
      req.query.keepSessions !== "true"
        ? db.select().from(scrapeSessions).where(eq(scrapeSessions.userId, userId))
        : Promise.resolve([]),
    ]);
    if (leadRowsToArchive.length > 0 || sessionRowsToArchive.length > 0) {
      const backupDir = path.resolve(process.cwd(), "backups");
      await fs.promises.mkdir(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await fs.promises.writeFile(
        path.join(backupDir, `before-delete-user-${userId}-${stamp}.json`),
        JSON.stringify({ userId, archivedAt: new Date().toISOString(), leads: leadRowsToArchive, sessions: sessionRowsToArchive }, null, 2),
        "utf8",
      );
    }

    // Leads reference sessions (FK, no cascade) → delete leads first.
    const deletedLeads = await db
      .delete(leads)
      .where(eq(leads.userId, userId))
      .returning({ id: leads.id });

    let deletedSessions = 0;
    if (req.query.keepSessions !== "true") {
      const rows = await db
        .delete(scrapeSessions)
        .where(eq(scrapeSessions.userId, userId))
        .returning({ id: scrapeSessions.id });
      deletedSessions = rows.length;
    }

    // Drop stale in-memory dedupe state so wiped firms can be scraped again.
    clearInMemoryLeadState(userId);

    res.json({ deletedLeads: deletedLeads.length, deletedSessions });
  } catch (err) {
    console.error("[api] delete leads failed:", err);
    res.status(500).json({ message: "Failed to delete data" });
  }
});

// ─── CSV builder ──────────────────────────────────────────────────────────────
type LeadRow = typeof leads.$inferSelect;

const INVESTOR_TYPE_ORDER = [
  "VC Firm", "Micro VC", "Seed Fund", "Angel Investor", "Syndicate",
  "Family Office", "Corporate VC", "Accelerator", "Growth Equity", "Investor",
];

function buildCSV(rows: LeadRow[]): string {
  // Excel-friendly, outreach-first column order. Grouped by investor type,
  // then firm name, so VC / Micro VC / Seed / Angel lists stay together.
  const sorted = [...rows].sort((a, b) => {
    const ar = INVESTOR_TYPE_ORDER.indexOf(a.investorType || "");
    const br = INVESTOR_TYPE_ORDER.indexOf(b.investorType || "");
    const aRank = ar === -1 ? 99 : ar;
    const bRank = br === -1 ? 99 : br;
    if (aRank !== bRank) return aRank - bRank;
    const af = (a.firmName || a.name || "").toLowerCase();
    const bf = (b.firmName || b.name || "").toLowerCase();
    if (af !== bf) return af.localeCompare(bf);
    return (a.name || "").localeCompare(b.name || "");
  });

  const header = [
    "Firm / Company", "Investor Type", "Contact Name", "Role / Title",
    "Email", "Email Status", "Email Verified",
    "Website", "LinkedIn URL",
    "Stages", "Sectors", "Check Size", "Fund Size",
    "Country", "City",
    "Pitch Form URL", "Has Pitch Form",
    "Phone", "Contact Phone",
    "Source", "Niche", "Name",
    "Email Source", "Archived Non-Person Email",
    "Twitter URL", "Crunchbase URL", "AngelList URL", "Profile / Maps URL",
    "Address", "Bio / Notes",
    "Rating", "Reviews", "Business Started", "Years in Business",
    "Accepts Global Founders",
  ].map(csv).join(",");

  const body = sorted.map((l) => [
    csv(l.firmName || l.name),
    csv(l.investorType ?? ""),
    csv(l.contactName || l.name),
    csv(l.roleTitle ?? l.contactRole ?? ""),
    csv(l.email ?? ""),
    csv(l.emailStatus ?? ""),
    l.emailVerified === 1 ? "Yes" : l.email ? "Unverified" : "",
    csv(l.website ?? ""),
    csv(l.linkedinUrl ?? ""),
    csv(l.stages ?? ""),
    csv(l.sectors ?? ""),
    csv(l.checkSize ?? ""),
    csv(l.fundSize ?? ""),
    csv(l.country),
    csv(l.city),
    csv(l.pitchFormUrl ?? ""),
    l.hasPitchForm === 1 ? "Yes" : "No",
    csv(formatPhone(l.phone, l.country)),
    csv(l.contactPhone ?? ""),
    csv(l.sourceType ?? "google_maps"),
    csv(l.niche),
    csv(l.name),
    csv(l.emailSource ?? ""),
    csv(l.genericEmail ?? ""),
    csv(l.twitterUrl ?? ""),
    csv(l.crunchbaseUrl ?? ""),
    csv(l.angellistUrl ?? ""),
    csv(l.mapsUrl ?? ""),
    csv(l.address ?? ""),
    csv(l.bio ?? ""),
    csv(l.rating ?? ""),
    l.reviewsCount ?? "",
    csv(l.businessStarted ?? ""),
    l.yearsInBusiness ?? "",
    csv(
      l.geoFocus === "global"
        ? "Yes"
        : l.geoFocus === "regional"
          ? "No — region only"
          : "Unknown",
    ),
  ].join(",")).join("\r\n");
  // BOM so Excel opens accents / ₹ / é correctly.
  return "\uFEFF" + header + "\r\n" + body + "\r\n";
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function csv(v: string): string { return `"${String(v ?? "").replace(/"/g, '""')}"`; }

function emitRouteSessionUpdate(
  s: typeof import("../shared/schema.js").scrapeSessions.$inferSelect,
  status: "running" | "completed" | "failed" | "paused",
): void {
  const startMs = s.startedAt ? new Date(s.startedAt).getTime() : Date.now();
  const endMs = s.completedAt ? new Date(s.completedAt).getTime() : Date.now();
  const elapsedMin = Math.max(0, (endMs - startMs) / 60_000);
  const leadsPerMinute =
    elapsedMin > 0.05 ? Math.round((s.leadsCount / elapsedMin) * 10) / 10 : 0;
  scraperEvents.emit("session_update", {
    sessionId: s.id,
    leadsCount: s.leadsCount,
    emailCount: s.emailCount,
    status,
    leadsPerMinute,
    startTime: startMs,
  });
}

function formatSession(s: typeof import("../shared/schema.js").scrapeSessions.$inferSelect) {
  const countries = tryParse<string[] | null>(s.country, null);
  const config = s.configJson ? tryParse<Record<string, any>>(s.configJson, {}) : {};
  const sourceType = (s.sourceType ?? "google_maps") as SourceType;
  const platforms = effectivePlatforms(
    sourceType,
    Array.isArray(config.platforms) ? config.platforms : [],
  );
  const startMs = s.startedAt ? new Date(s.startedAt).getTime() : Date.now();
  const endMs = s.completedAt ? new Date(s.completedAt).getTime() : Date.now();
  const elapsedMin = Math.max(0, (endMs - startMs) / 60_000);
  const leadsPerMinute =
    elapsedMin > 0.05 ? Math.round((s.leadsCount / elapsedMin) * 10) / 10 : 0;
  return {
    ...s,
    sourceType,
    niches:     tryParse<string[]>(s.niches, []),
    cities:     tryParse<string[]>(s.cities, []),
    countries:  Array.isArray(countries) ? countries : [s.country],
    country:    Array.isArray(countries) ? countries.join(", ") : s.country,
    config,
    platforms,
    startTime:  startMs,
    leadsPerMinute,
  };
}

function tryParse<T>(v: string, fallback: T): T {
  try { return JSON.parse(v) as T; } catch { return fallback; }
}
