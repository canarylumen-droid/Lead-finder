import pLimit from "p-limit";
import * as cheerio from "cheerio";
import {
  cancelledSessions,
  waitIfPaused,
  loadGlobalSeen,
  insertLeadRecord,
  updateLeadEmail,
  updateLeadPitchForm,
  markLeadEmailFailed,
  finalizeSession,
  withTimeout,
  type SessionState,
} from "./shared-session.js";
import { findEmailForPerson, isFirmWebsite, hasMXRecord, emailMatchesPersonName } from "./email-finder.js";
import { detectPitchFormForSite, type PitchFormResult } from "./pitch-detector.js";
import { classifyInvestorType, extractCheckSizeFromText, extractGeoFocusFromText } from "./investor-classifier.js";
import { enrichLeadWithAI } from "./ai-enricher.js";

export interface NfxListSummary {
  slug: string;
  title: string;
  url: string;
}

export interface NfxScrapeConfig {
  sessionId: number;
  userId: number;
  niches: string[];       // sectors / keywords e.g. ["ai", "fintech", "saas"]
  stages: string[];       // e.g. ["pre-seed", "seed", "series-a"]
  investorTypes?: string[]; // e.g. ["VC Firm", "Angel Investor", "Micro VC"]
  nfxListSlugs: string[]; // explicit list slugs chosen by user
  cities: string[];       // optional location filter
  countries: string[];    // optional country filter
  targetVolume: number;
  includeEmailPatterns: boolean;
  onlyWithPitchForm: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp: boolean;
  aiEnrich: boolean;
  /** Shared across sources when running an "All Sources" session. */
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  /** false = don't mark the session finished (another source still runs). */
  finalize?: boolean;
}

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

let _cachedLists: { lists: NfxListSummary[]; fetchedAt: number } | null = null;

// NFX Signal rate-limits bursts with HTTP 429 — back off for a while instead
// of hammering it from every parallel profile/list request.
let nfxBlockedUntil = 0;
const NFX_COOLDOWN_MS = 10 * 60_000;
const nfxIsBlocked = () => Date.now() < nfxBlockedUntil;
const noteNfxBlocked = () => {
  nfxBlockedUntil = Date.now() + NFX_COOLDOWN_MS;
};

function titleFromSlug(slug: string): string {
  return slug
    .replace(/^top-/, "")
    .replace(/-investors$/, "")
    .split("-")
    .map((w) => (w === "ai" || w === "saas" || w === "vr" || w === "ar" || w === "b2b" ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export async function fetchNfxInvestorLists(): Promise<NfxListSummary[]> {
  if (_cachedLists && Date.now() - _cachedLists.fetchedAt < 3_600_000) {
    return _cachedLists.lists;
  }
  if (nfxIsBlocked()) return _cachedLists?.lists ?? [];

  try {
    const res = await fetch("https://signal.nfx.com/investor-lists", {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) {
      noteNfxBlocked();
      return _cachedLists?.lists ?? [];
    }
    if (!res.ok) return _cachedLists?.lists ?? [];
    const html = await res.text();
    const $ = cheerio.load(html);
    const seen = new Set<string>();
    const lists: NfxListSummary[] = [];

    $('a[href^="/investor-lists/"]').each((_, el) => {
      const href = $(el).attr("href") || "";
      const slug = href.replace(/^\/investor-lists\//, "").split(/[?#]/)[0].trim();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);
      const rawText = $(el).text().trim();
      lists.push({
        slug,
        title: rawText && rawText.length > 2 ? rawText : titleFromSlug(slug),
        url: `https://signal.nfx.com/investor-lists/${slug}`,
      });
    });

    if (lists.length > 0) {
      _cachedLists = { lists, fetchedAt: Date.now() };
    }
    return lists;
  } catch {
    return _cachedLists?.lists ?? [];
  }
}

function parseApolloState(html: string): Record<string, any> | null {
  const idx = html.indexOf("window.__APOLLO_STATE__");
  if (idx === -1) return null;
  const eqIdx = html.indexOf("=", idx);
  if (eqIdx === -1) return null;
  const start = html.indexOf("{", eqIdx);
  if (start === -1) return null;

  // Find matching closing brace or script end
  const endMarker = html.indexOf("</script>", start);
  const chunk = endMarker !== -1 ? html.slice(start, endMarker).trim() : html.slice(start);
  const cleaned = chunk.replace(/;\s*$/, "");

  try {
    return JSON.parse(cleaned);
  } catch {
    // Fallback: locate balanced JSON object
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(cleaned.slice(0, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }
}

function formatMoney(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${n}`;
}

function formatCheckSize(min: any, max: any, target: any): string | null {
  const minS = formatMoney(min);
  const maxS = formatMoney(max);
  const tgtS = formatMoney(target);
  if (minS && maxS) return tgtS ? `${minS} – ${maxS} (target ${tgtS})` : `${minS} – ${maxS}`;
  if (tgtS) return `Target ${tgtS}`;
  if (minS) return `Min ${minS}`;
  if (maxS) return `Up to ${maxS}`;
  return null;
}

function formatPosition(pos: string | null | undefined): string | null {
  if (!pos) return null;
  return pos
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function resolveRef(state: Record<string, any>, ref: any): any {
  if (!ref || typeof ref !== "object" || !ref.id) return null;
  return state[ref.id] ?? null;
}

interface ParsedInvestorProfile {
  slug: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  roleTitle: string | null;
  firmName: string | null;
  fundSize: string | null;
  investorType: string | null;
  checkSize: string | null;
  stages: string | null;
  sectors: string | null;
  city: string;
  country: string;
  website: string | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  crunchbaseUrl: string | null;
  angellistUrl: string | null;
  bio: string | null;
  relatedSlugs: string[];
}

async function fetchInvestorProfile(slug: string): Promise<ParsedInvestorProfile | null> {
  if (nfxIsBlocked()) return null;
  try {
    const res = await fetch(`https://signal.nfx.com/investors/${encodeURIComponent(slug)}`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 429) {
      noteNfxBlocked();
      return null;
    }
    if (!res.ok) return null;
    const html = await res.text();
    const state = parseApolloState(html);
    if (!state) return null;

    const keys = Object.keys(state);
    const profKey = keys.find((k) => k.startsWith("PublicInvestorProfile:"));
    if (!profKey) return null;
    const prof = state[profKey];

    const person = resolveRef(state, prof.person) ??
      Object.values(state).find((v: any) => v?.__typename === "PublicPerson");
    if (!person?.name) return null;

    const firm = resolveRef(state, prof.firm) ??
      Object.values(state).find((v: any) => v?.__typename === "PublicFirm" || v?.__typename === "Firm");

    const loc = resolveRef(state, prof.location);
    const locName: string = loc?.display_name || loc?.name || "";
    const parts = locName.split(",").map((s: string) => s.trim()).filter(Boolean);
    const city = parts[0] || "Remote";
    const country = parts.length > 1 ? parts[parts.length - 1] : "Global";

    const rolesArr: string[] = Array.isArray(person.roles?.json) ? person.roles.json : [];
    const roleHint = `${rolesArr.join(" ")} ${formatPosition(prof.position) ?? ""} ${firm?.name ?? ""} ${prof.headline ?? ""}`;
    const investorType = rolesArr.length > 0
      ? rolesArr.join(", ")
      : classifyInvestorType(roleHint, "VC / Investor");

    // Extract list names (which encode sector + stage on NFX, e.g. "AI (Pre-Seed)")
    const listRefs: any[] = Array.isArray(prof.investor_lists) ? prof.investor_lists : [];
    const listNames: string[] = [];
    const stageSet = new Set<string>();
    const sectorSet = new Set<string>();

    for (const ref of listRefs) {
      const lst = resolveRef(state, ref);
      const lname: string = lst?.name || "";
      if (!lname) continue;
      listNames.push(lname);
      if (/pre-seed/i.test(lname)) stageSet.add("Pre-Seed");
      if (/\bseed\b/i.test(lname) && !/pre-seed/i.test(lname)) stageSet.add("Seed");
      if (/series a/i.test(lname)) stageSet.add("Series A");
      if (/series b/i.test(lname)) stageSet.add("Series B+");
      const cleanedSector = lname
        .replace(/\(.*?\)/g, "")
        .replace(/top /i, "")
        .replace(/investors?/i, "")
        .trim();
      if (cleanedSector && cleanedSector.length < 40) sectorSet.add(cleanedSector);
    }

    // Also pull related investor slugs from connections / network lists in state
    const relatedSlugs: string[] = [];
    for (const k of keys) {
      if (k.startsWith("PublicPerson:") || k.startsWith("Person:")) {
        const s = state[k]?.slug;
        if (s && s !== slug) relatedSlugs.push(s);
      }
    }

    const firmUrl = isFirmWebsite(person.url) ? person.url : null;

    return {
      slug,
      name: person.name,
      firstName: person.first_name ?? null,
      lastName: person.last_name ?? null,
      roleTitle: formatPosition(prof.position) ?? (rolesArr[0] || "Investor"),
      firmName: firm?.name ?? null,
      fundSize: firm?.current_fund_size ?? null,
      investorType,
      checkSize: formatCheckSize(prof.min_investment, prof.max_investment, prof.target_investment)
        || extractCheckSizeFromText(`${prof.headline ?? ""} ${prof.areas_of_interest_freeform ?? ""}`),
      stages: stageSet.size > 0 ? Array.from(stageSet).join(", ") : null,
      sectors: sectorSet.size > 0 ? Array.from(sectorSet).slice(0, 6).join(", ") : null,
      city,
      country,
      website: firmUrl,
      linkedinUrl: person.linkedin_url ?? null,
      twitterUrl: person.twitter_url ?? null,
      crunchbaseUrl: person.crunchbase_url ?? null,
      angellistUrl: person.angellist_url ?? null,
      bio: prof.areas_of_interest_freeform || prof.headline || null,
      relatedSlugs,
    };
  } catch {
    return null;
  }
}

async function fetchListInvestorSlugs(listSlug: string): Promise<string[]> {
  if (nfxIsBlocked()) return [];
  try {
    const res = await fetch(`https://signal.nfx.com/investor-lists/${encodeURIComponent(listSlug)}`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) {
      noteNfxBlocked();
      return [];
    }
    if (!res.ok) return [];
    const html = await res.text();
    const state = parseApolloState(html);
    if (!state) return [];

    const slugs = new Set<string>();
    for (const [k, v] of Object.entries(state)) {
      if ((k.startsWith("Person:") || k.startsWith("PublicPerson:")) && (v as any)?.slug) {
        slugs.add(String((v as any).slug));
      }
    }
    return Array.from(slugs);
  } catch {
    return [];
  }
}

function matchListsForConfig(allLists: NfxListSummary[], config: NfxScrapeConfig): string[] {
  if (config.nfxListSlugs.length > 0) {
    return Array.from(new Set(config.nfxListSlugs));
  }

  const chosen = new Set<string>();
  const terms = [
    ...config.niches.map((n) => n.toLowerCase()),
    ...config.stages.map((s) => s.toLowerCase()),
    ...(config.investorTypes ?? []).map((t) => t.toLowerCase().replace(/\s*firm$/i, "").replace(/\s*investor$/i, "").trim()),
  ].filter(Boolean);

  if (terms.length > 0) {
    for (const l of allLists) {
      const hay = `${l.slug} ${l.title}`.toLowerCase();
      if (terms.some((t) => hay.includes(t) || t.split(/\s+/).every((w) => hay.includes(w)))) {
        chosen.add(l.slug);
      }
    }
  }

  // Fallback to top general seed/pre-seed lists if nothing matched
  if (chosen.size === 0) {
    for (const l of allLists.slice(0, 15)) chosen.add(l.slug);
  }

  return Array.from(chosen);
}

const IGNORE_FIRM_NAMES = new Set([
  "self-employed", "self employed", "angel", "angel investor", "independent", "stealth", "stealth startup", "n/a", "none",
]);

async function resolveFirmDomainFromName(
  firmName: string | null | undefined,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (!firmName) return null;
  const trimmed = firmName.trim();
  const key = trimmed.toLowerCase();
  if (IGNORE_FIRM_NAMES.has(key) || trimmed.length < 3) return null;
  if (cache.has(key)) return cache.get(key) ?? null;

  const slug = key
    .replace(/\b(llc|inc|ltd|lp|corp|co|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
  if (slug.length < 3) {
    cache.set(key, null);
    return null;
  }

  const baseNoSuffix = key
    .replace(/\b(llc|inc|ltd|lp|ventures|capital|partners|fund|management|group|vc)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

  const candidates = Array.from(new Set([
    `${slug}.com`,
    `${slug}.vc`,
    ...(baseNoSuffix.length >= 3 ? [`${baseNoSuffix}.vc`, `${baseNoSuffix}vc.com`, `${baseNoSuffix}ventures.com`, `${baseNoSuffix}capital.com`] : []),
  ])).slice(0, 5);

  for (const domain of candidates) {
    const hasMx = await hasMXRecord(domain);
    if (!hasMx) continue;
    try {
      const r = await fetch(`https://${domain}`, {
        method: "HEAD",
        headers: HEADERS,
        signal: AbortSignal.timeout(2500),
      });
      if (r.ok || r.status < 400) {
        const origin = `https://${domain}`;
        cache.set(key, origin);
        return origin;
      }
    } catch {}
  }

  cache.set(key, null);
  return null;
}

export async function runNfxSignalScrape(config: NfxScrapeConfig): Promise<void> {
  const {
    sessionId, userId, targetVolume, includeEmailPatterns,
    onlyWithPitchForm, verifySmtp, aiEnrich,
  } = config;
  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const firmDomainCache = new Map<string, string | null>();
  const pitchCache = new Map<string, PitchFormResult>();
  const selectedTypes = (config.investorTypes ?? []).filter(Boolean);
  const isAngelMode = selectedTypes.length > 0 && selectedTypes.every((t) => /angel/i.test(t));
  const roleMailbox = (e: string) => /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);

  try {
    const allLists = await fetchNfxInvestorLists();
    const matchedListSlugs = matchListsForConfig(allLists, config);

    console.log(
      `[nfx] session=${sessionId} | matchedLists=${matchedListSlugs.length} | target=${targetVolume}`,
    );

    const listLimit = pLimit(4);
    const profileLimit = pLimit(4);

    const candidateSlugs = new Set<string>();
    const processedSlugs = new Set<string>();

    // Step 1: Collect investor slugs from matching NFX lists
    await Promise.all(
      matchedListSlugs.slice(0, 16).map((listSlug) =>
        listLimit(async () => {
          if (cancelledSessions.has(sessionId) || nfxIsBlocked()) return;
          if (candidateSlugs.size >= targetVolume * 2) return;
          const slugs = await fetchListInvestorSlugs(listSlug);
          slugs.forEach((s) => candidateSlugs.add(s));
        }),
      ),
    );

    const locationFilters = [...config.cities, ...config.countries].map((s) => s.toLowerCase());
    const nicheLabel = config.niches[0] || config.stages[0] || "VC & Investors";

    const processSlug = async (slug: string) => {
      if (cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume) return;
      if (nfxIsBlocked()) return;
      if (await waitIfPaused(sessionId, state)) return;
      if (processedSlugs.has(slug)) return;
      processedSlugs.add(slug);

      const profile = await withTimeout(fetchInvestorProfile(slug), 15_000, null);
      if (!profile) return;

      // Enqueue related investor slugs if we still need more volume
      if (candidateSlugs.size < targetVolume * 2) {
        for (const rel of profile.relatedSlugs) {
          if (!processedSlugs.has(rel)) candidateSlugs.add(rel);
        }
      }

      // Optional location filter
      if (locationFilters.length > 0) {
        const locHay = `${profile.city} ${profile.country}`.toLowerCase();
        if (!locationFilters.some((f) => locHay.includes(f))) {
          return;
        }
      }

      // Resolve firm website if person.url wasn't a firm site
      let firmSite = isFirmWebsite(profile.website) ? profile.website : null;
      if (!firmSite && profile.firmName) {
        firmSite = await resolveFirmDomainFromName(profile.firmName, firmDomainCache);
      }

      // Global-founder check (NFX bios rarely state geo policy — most stay "unknown")
      const geoFocus = extractGeoFocusFromText(profile.bio ?? "");
      if (config.onlyGlobalFounders && geoFocus === "regional") {
        return;
      }

      // Optional AI enrichment
      let aiFields = null;
      if (aiEnrich && (profile.bio || profile.sectors)) {
        aiFields = await enrichLeadWithAI({
          name: profile.name,
          headline: `${profile.roleTitle ?? ""} at ${profile.firmName ?? ""}`,
          firmName: profile.firmName,
          bio: profile.bio,
          sourceType: "nfx_signal",
        });
      }

      // EMAIL-FIRST: resolve the investor's email BEFORE inserting.
      let resolvedEmail: string | null = null;
      let resolvedSource = "website_scraped";
      let resolvedStatus = "unverified";
      let resolvedVerified = 0;
      if (firmSite) {
        const emailRes = await withTimeout(
          findEmailForPerson({
            websiteUrl: firmSite,
            profileUrl: firmSite,
            firstName: profile.firstName,
            lastName: profile.lastName,
            allowPatternFallback: includeEmailPatterns,
            verifySmtp,
            requireNameMatch: true,
          }),
          18_000,
          null,
        );
        if (
          emailRes &&
          emailRes.email &&
          emailRes.verified &&
          emailMatchesPersonName(emailRes.email, profile.firstName, profile.lastName) &&
          (!isAngelMode || !roleMailbox(emailRes.email))
        ) {
          resolvedEmail = emailRes.email;
          resolvedSource = emailRes.source;
          resolvedStatus = emailRes.emailStatus ?? "unverified";
          resolvedVerified = 1;
        }
      }
      if (!resolvedEmail || !resolvedVerified) return;

      // Pitch-form detection only after a verified email is found.
      let pitchInfo: PitchFormResult = { hasPitchForm: false, pitchFormUrl: null, formKind: null };
      if (firmSite) {
        const origin = new URL(firmSite.startsWith("http") ? firmSite : `https://${firmSite}`).origin;
        if (pitchCache.has(origin)) {
          pitchInfo = pitchCache.get(origin)!;
        } else {
          pitchInfo = await withTimeout(detectPitchFormForSite(origin), 8_000, pitchInfo);
          pitchCache.set(origin, pitchInfo);
        }
      }
      if (onlyWithPitchForm && !pitchInfo.hasPitchForm) return;

      const leadId = await insertLeadRecord(
        {
          sessionId,
          userId,
          sourceType: "nfx_signal",
          niche: nicheLabel,
          city: profile.city,
          country: profile.country,
          name: profile.name,
          phone: null,
          website: firmSite ?? profile.website,
          rating: null,
          reviewsCount: null,
          address: profile.firmName,
          email: resolvedEmail,
          emailVerified: resolvedVerified,
          emailSource: resolvedSource,
          emailStatus: resolvedStatus,
          mapsUrl: `https://signal.nfx.com/investors/${profile.slug}`,
          pitchFormUrl: pitchInfo.pitchFormUrl,
          hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
          roleTitle: aiFields?.roleTitle || profile.roleTitle,
          firmName: aiFields?.firmName || profile.firmName,
          linkedinUrl: profile.linkedinUrl,
          twitterUrl: profile.twitterUrl,
          crunchbaseUrl: profile.crunchbaseUrl,
          angellistUrl: profile.angellistUrl,
          investorType: aiFields?.investorType || profile.investorType,
          stages: aiFields?.stages || profile.stages,
          sectors: aiFields?.sectors || profile.sectors,
          checkSize: profile.checkSize,
          fundSize: profile.fundSize,
          geoFocus,
          bio: aiFields?.summary || profile.bio,
        },
        sessionId,
        state,
        globalSeen,
      );

      if (!leadId) return;

      if (pitchInfo.hasPitchForm && pitchInfo.pitchFormUrl) {
        await updateLeadPitchForm(leadId, pitchInfo.pitchFormUrl).catch(() => {});
      }
    };

    // Step 2: Process candidate slugs in waves (allows graph expansion if targetVolume > initial list count)
    while (state.leadsCount < targetVolume && !cancelledSessions.has(sessionId) && !nfxIsBlocked()) {
      const pending = Array.from(candidateSlugs).filter((s) => !processedSlugs.has(s));
      if (pending.length === 0) break;

      const remaining = targetVolume - state.leadsCount;
      const batch = pending.slice(0, Math.min(pending.length, remaining + 2));
      await Promise.all(batch.map((slug) => profileLimit(() => processSlug(slug))));
    }

    // Drain email queue
    if (shouldFinalize) await finalizeSession(sessionId, state);
    console.log(`[nfx] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[nfx] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) await finalizeSession(sessionId, state, err?.message ?? "NFX Signal scrape failed");
  }
}
