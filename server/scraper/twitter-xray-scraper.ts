import pLimit from "p-limit";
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
  sleep,
  type SessionState,
} from "./shared-session.js";
import {
  fetchPage,
  findEmailForPerson,
  isFirmWebsite,
  isValidEmail,
  verifyEmailAddress,
  emailMatchesPersonName,
  discoverInvestorSubpages,
  extractDomain,
  isContactableInvestorEmail,
} from "./email-finder.js";
import { detectPitchFormForSite, type PitchFormResult } from "./pitch-detector.js";
import {
  classifyInvestorType,
  extractMetadataFromPages,
  extractCheckSizeFromText,
  extractSectorsFromText,
  extractStagesFromText,
  extractGeoFocusFromText,
  matchInvestorRule,
  ALL_INVESTOR_TYPES,
  UNCLASSIFIED_LABEL,
} from "./investor-classifier.js";
import {
  isBlockedInvestorHost,
  isNonInvestorBusiness,
  isNicheRelevant,
  isJunkFirmName,
  isJunkPersonName,
  isValidInvestorType,
  isCompatibleInvestorType,
} from "./investor-quality.js";
import { enrichLeadWithAI } from "./ai-enricher.js";
import { collectSearchHits } from "./search-engines.js";

export interface TwitterXrayConfig {
  sessionId: number;
  userId: number;
  niches: string[];       // sectors/keywords e.g. ["Venture Capital", "Angel Investor", "AI"]
  roles: string[];        // roles e.g. ["General Partner", "Managing Partner", "Founder"]
  investorTypes?: string[];
  cities: string[];       // optional cities
  cityCountryMap: Record<string, string>;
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

const SKIP_COMPANY_HOSTS = [
  "x.com", "facebook.com", "twitter.com", "x.com", "instagram.com",
  "youtube.com", "crunchbase.com", "wikipedia.org", "bloomberg.com", "forbes.com",
  "yahoo.com", "bing.com", "google.com", "glassdoor.com", "indeed.com",
];

function parseProfileTitle(rawTitle: string): {
  name: string;
  roleTitle: string | null;
  firmName: string | null;
} | null {
  const cleaned = rawTitle
    .replace(/\s*[|\/\-–—]\s*X\s*$/i, "")
    .replace(/\s+on X\s*$/i, "")
    .replace(/\s*[|\/\-–—]\s*Twitter\s*$/i, "")
    .replace(/\s+\/\s*Twitter\s*$/i, "")
    .replace(/\s*\(@[^)]+\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  const dashParts = cleaned.split(/\s+[|\-–—:]\s+/).map((s) => s.trim()).filter(Boolean);
  const name = (dashParts[0] || cleaned).trim();
  if (!name || name.length < 2 || name.length > 70) return null;
  if (/^(home|log in|sign up|explore|search|x)$/i.test(name)) return null;
  let roleTitle: string | null = null;
  let firmName: string | null = null;
  const ROLE_WORD = /\b(partner|principal|investor|founder|director|associate|analyst|advisor|managing|general|head|chief|ceo|cto|coo|cfo|president|vice president|vp|board|chair|angel|scout|venture|capital|fund|manager|lead|operating|staff|engineer|researcher|scientist|consultant|physician|doctor|surgeon|investing)\b/i;
  if (dashParts.length >= 2) {
    const rest = dashParts.slice(1).join(" - ");
    const atMatch = rest.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
    if (atMatch) { roleTitle = atMatch[1].trim(); firmName = atMatch[2].trim(); }
    else if (ROLE_WORD.test(rest)) roleTitle = rest;
    else if (rest.length >= 2 && rest.length <= 60 && /[A-Za-z]/.test(rest)) firmName = rest;
    else roleTitle = rest;
  }
  return { name, roleTitle, firmName };
}

function isPersonProfileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "x.com" && host !== "twitter.com" && host !== "mobile.twitter.com") return false;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length !== 1) return false;
    const handle = parts[0].toLowerCase();
    const blocked = new Set(["home","explore","search","notifications","messages","settings","i","intent","login","signup","tos","privacy","about","compose","hashtag"]);
    return !blocked.has(handle) && /^[a-zA-Z0-9_]{1,30}$/.test(parts[0]);
  } catch { return false; }
}

function cleanProfileUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length >= 1) return `https://x.com/${parts[0]}`;
  } catch {}
  return raw.replace(/[?#].*$/, "").replace(/\/$/, "");
}

function parseExperienceFirm(snippet: string): string | null {
  const m = snippet.match(/Experience:\s*([^·\n]+?)(?:\s*·|\s*Education:|\s*Location:|$)/i);
  if (m && m[1]) {
    const f = m[1].trim();
    if (f.length >= 2 && f.length <= 60) return f;
  }
  const atM = snippet.match(/\b(?:Partner|Principal|Investor|Founder|Director|Managing Director|Associate)\s+(?:at|@|of)\s+([A-Z][A-Za-z0-9&.\- ]{1,40}?)(?=\s*[·,|•.\n]|$)/);
  if (atM && atM[1]) {
    const f = atM[1].trim();
    if (f.length >= 2 && f.length <= 50) return f;
  }
  return null;
}

function parseSnippetLocation(snippet: string): string | null {
  const m = snippet.match(/Location:\s*([^·\n]+?)(?:\s*·|\s*\d+\+?\s*connections|$)/i);
  if (m && m[1]) return m[1].trim();
  return null;
}

async function findFirmWebsite(
  firmName: string,
  shouldStop?: () => boolean,
): Promise<string | null> {
  if (!firmName || firmName.length < 2) return null;
  try {
    const q = `"${firmName}" official website`;
    const hits = await collectSearchHits(null, q, 1, undefined, shouldStop);
    for (const h of hits) {
      try {
        const u = new URL(h.href);
        const host = u.hostname.toLowerCase();
        if (SKIP_COMPANY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) continue;
        if (isBlockedInvestorHost(host)) continue;
        if (isFirmWebsite(u.origin)) return u.origin;
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}

function buildXrayQueries(config: TwitterXrayConfig): Array<{ query: string; niche: string; city: string; country: string }> {
  const keywords = config.niches.length > 0
    ? config.niches
    : config.investorTypes && config.investorTypes.length > 0
      ? config.investorTypes
      : ["Venture Capital", "Angel Investor"];
  const roles = config.roles.length > 0 ? config.roles : [""];
  const rawCities = config.cities.length > 0 ? config.cities : [""];
  const cities = Array.from(
    new Set(rawCities.map((c) => (/^(global|worldwide|anywhere|remote)$/i.test(c.trim()) ? "" : c.trim()))),
  );
  const invTypesForAngel = config.investorTypes ?? [];
  const isAngelMode = invTypesForAngel.length > 0 && invTypesForAngel.every((t) => /angel/i.test(t));

  const queries: Array<{ query: string; niche: string; city: string; country: string }> = [];
  const seen = new Set<string>();
  const push = (query: string, niche: string, city: string, country: string) => {
    const q = query.replace(/\s+/g, " ").trim();
    const k = q.toLowerCase();
    if (!q || seen.has(k) || queries.length >= 140) return;
    seen.add(k);
    queries.push({ query: q, niche, city, country });
  };

  for (const kw of keywords.slice(0, 2)) {
    for (const role of roles.slice(0, 2)) {
      for (const city of cities) {
        const loc = city ? `"${city}"` : "";
        const rolePart = role ? `"${role}"` : "";
        const meta = { niche: role ? `${kw} - ${role}` : kw, city: city || "Global", country: city ? (config.cityCountryMap[city] ?? "Global") : "Global" };
        push(`site:x.com "${kw}" ${rolePart} ${loc} ("venture capital" OR "angel investor" OR "investor")`.trim(), meta.niche, meta.city, meta.country);
        push(`site:x.com "${kw}" ${rolePart} ${loc} ("portfolio" OR "investments" OR "pitch us" OR "email")`.trim(), meta.niche, meta.city, meta.country);
      }
    }
  }
  return queries;
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

function extractEmailsFromText(text: string): string[] {
  const matches = text.match(EMAIL_REGEX) || [];
  return Array.from(new Set(matches.map((e) => e.toLowerCase()).filter(isValidEmail)));
}

// Team/contact/pitch pages are discovered per homepage and fetched once per
// firm website, then reused by email finding, pitch-form detection and
// multiple profiles from the same firm.

export async function runTwitterXrayScrape(config: TwitterXrayConfig): Promise<void> {
  const {
    sessionId, userId, targetVolume, includeEmailPatterns,
    onlyWithPitchForm, verifySmtp, aiEnrich,
  } = config;
  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const selectedTypes = (config.investorTypes ?? []).filter(Boolean);
  const strictTypes = selectedTypes.length > 0 && selectedTypes.length < ALL_INVESTOR_TYPES.length;
  // Only angel-ONLY requests use angel mode; Angel + VC mixed must keep VCs/role mailboxes.
  const isAngelMode = selectedTypes.length > 0 && selectedTypes.every((t) => /angel/i.test(t));
  const roleMailbox = (e: string) => /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);
  const personalishMailbox = (e: string) => !roleMailbox(e);
  const firmSiteCache = new Map<string, string | null>();
  const pitchCache = new Map<string, PitchFormResult>();
  const firmPagesCache = new Map<string, Promise<Array<{ url: string; html: string | null }>>>();
  const firmPagesLimit = pLimit(8);
  const pitchQueue = pLimit(4);
  const pitchDefault = (): PitchFormResult => ({ hasPitchForm: false, pitchFormUrl: null, formKind: null });
  // Supplementary source: never keep an "all sources" run alive indefinitely.
  const xrayDeadline = Date.now() + Math.max(45_000, Math.min(90_000, targetVolume * 5_000));
  const stopNow = () =>
    cancelledSessions.has(sessionId) ||
    state.leadsCount >= targetVolume ||
    Date.now() >= xrayDeadline;

  // Fetch a firm's team/contact/pitch pages once and reuse them for email
  // finding, pitch detection and every profile that maps to the same firm.
  const getFirmPages = (origin: string): Promise<Array<{ url: string; html: string | null }>> => {
    const cached = firmPagesCache.get(origin);
    if (cached) return cached;
    const task = firmPagesLimit(async () => {
      const base = origin.startsWith("http") ? origin : `https://${origin}`;
      const home = await fetchPage(base, 9000);
      if (!home) return [{ url: base, html: null as string | null }];
      if (stopNow()) return [{ url: base, html: home }];
      const subpages = discoverInvestorSubpages(home, base, 5);
      const rest = await Promise.all(
        subpages.map(async (u) => ({
          url: u,
          html: await fetchPage(u, 8000),
        })),
      );
      return [{ url: base, html: home }, ...rest];
    }).catch(() => [{ url: origin, html: null as string | null }]);
    firmPagesCache.set(origin, task);
    return task;
  };

  // Pitch-form detection for saved leads runs off the critical path and
  // reuses already-fetched firm pages (no extra network probes).
  const schedulePitchDetection = (leadId: number, site: string) => {
    pitchQueue(async () => {
      let info = pitchCache.get(site);
      if (!info) {
        const pages = await getFirmPages(site);
        info = await withTimeout(
          detectPitchFormForSite(site, pages, { probeMissing: false }),
          8_000,
          pitchDefault(),
        );
        pitchCache.set(site, info);
      }
      if (info.hasPitchForm && info.pitchFormUrl) {
        await updateLeadPitchForm(leadId, info.pitchFormUrl).catch(() => {});
      }
    }).catch(() => {});
  };

  try {
    const queries = buildXrayQueries(config);
    console.log(`[twitter-xray] session=${sessionId} | queries=${queries.length} | target=${targetVolume}`);

    const queryLimit = pLimit(8);
    const firmLookupLimit = pLimit(10);
    const seenUrls = new Set<string>();
    const stats = { seen: 0, noEmail: 0, saved: 0 };

    await Promise.all(
      queries.map((q) =>
        queryLimit(async () => {
          if (stopNow()) return;
          if (await waitIfPaused(sessionId, state)) return;

          try {
            const hits = await collectSearchHits(
              null,
              q.query,
              1,
              (href) =>
                /https?:\/\/(www\.)?(x\.com|twitter\.com)\/[A-Za-z0-9_]{1,30}(?:$|[?#/])/i.test(href) &&
                !/\/status\//.test(href),
              stopNow,
            );

            for (const h of hits) {
              const item = { title: h.title, link: h.href, snippet: h.snippet };
              if (await waitIfPaused(sessionId, state)) break;
                if (stopNow()) break;

                const profileUrl = cleanProfileUrl(item.link || "");
                if (!isPersonProfileUrl(profileUrl)) continue;
                if (seenUrls.has(profileUrl)) continue;
                seenUrls.add(profileUrl);
                stats.seen++;

                let parsed = parseProfileTitle(item.title);
                if (!parsed) {
                  try {
                    const handle = new URL(profileUrl).pathname.split('/').filter(Boolean)[0] || '';
                    if (!handle) continue;
                    parsed = { name: handle.replace(/_/g, ' '), roleTitle: null, firmName: null };
                    if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] handle-fallback handle=${handle} title="${(item.title || "").slice(0, 80)}"`);
                  } catch { continue; }
                }

                const inferredFirm = parsed.firmName || parseExperienceFirm(item.snippet);
                const inferredLoc = parseSnippetLocation(item.snippet);
                const city = inferredLoc || q.city;

                let aiFields = null;
                if (aiEnrich) {
                  aiFields = await enrichLeadWithAI({
                    name: parsed.name,
                    headline: item.title,
                    firmName: inferredFirm,
                    bio: item.snippet,
                    sourceType: "twitter_xray",
                  });
                }

                const finalFirm = (aiFields?.firmName || inferredFirm || "").replace(/\s+/g, " ").trim();
                const finalRole = aiFields?.roleTitle || parsed.roleTitle;
                if (!finalFirm || finalFirm.length < 2 || isJunkFirmName(finalFirm) || isJunkPersonName(parsed.name)) {
                  if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] firm-skip name="${parsed.name}" firm="${finalFirm}"`);
                  continue;
                }

                const nameParts = parsed.name.split(/\s+/);
                const firstName = nameParts[0] ?? null;
                const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : null;

                const snippetText = `${item.title} ${item.snippet}`;
                const snippetMatched = matchInvestorRule(snippetText, [...ALL_INVESTOR_TYPES]);
                const geoFocus = extractGeoFocusFromText(`${item.snippet ?? ""} ${item.title ?? ""}`);

                // Cheap snippet checks BEFORE spending a search-engine lookup on
                // the firm website: keeps X-Ray search load and junk low.
                if (selectedTypes.length > 0) {
                  const investorSignal = /investor|venture|angel|partner|general partner|managing partner|vc\b|capital|fund|family office|scout|syndicate|startup advisor|lp\b|principal|head of investments/i;
                  const text = `${item.title ?? ""} ${item.snippet ?? ""} ${parsed.firmName ?? ""}`;
                  if (!investorSignal.test(text)) {
                    if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] signal-skip name="${parsed.name}" firm="${finalFirm}" title="${(item.title || "").slice(0, 80)}"`);
                    continue;
                  }
                }
                if (config.onlyGlobalFounders && geoFocus === "regional") continue;

                // Resolve firm website (cached) so we can scrape email & check pitch forms
                let firmWebsite: string | null = null;
                const cacheKey = finalFirm.toLowerCase();
                if (firmSiteCache.has(cacheKey)) {
                  firmWebsite = firmSiteCache.get(cacheKey) ?? null;
                } else {
                  firmWebsite = await firmLookupLimit(() => findFirmWebsite(finalFirm, stopNow));
                  firmSiteCache.set(cacheKey, firmWebsite);
                }
                if (!firmWebsite) {
                  if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] site-missing firm="${finalFirm}"`);
                  stats.noEmail++;
                  continue;
                }
                const siteDomain = extractDomain(firmWebsite);
                if (!siteDomain || isBlockedInvestorHost(siteDomain)) continue;

                const pages = await getFirmPages(firmWebsite);
                const pageMeta = extractMetadataFromPages(pages, firmWebsite, {
                  investorType: selectedTypes[0] || "VC Firm",
                  stages: null,
                  sectors: config.niches.join(", ") || null,
                  candidates: [...ALL_INVESTOR_TYPES],
                });
                const matchedType = pageMeta.classified ? pageMeta.investorType : snippetMatched;
                // Angel-only stays strict; other selections accept only types
                // compatible with what the user asked for (e.g. Micro VC → micro/
                // seed/VC funds, never family offices or accelerators).
                if (isAngelMode) {
                  if (!matchedType || !/angel|individual|operator/i.test(matchedType)) {
                    if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] type-skip name="${parsed.name}" firm="${finalFirm}" matched="${matchedType}"`);
                    continue;
                  }
                } else if (strictTypes) {
                  if (!matchedType || !isCompatibleInvestorType(matchedType, selectedTypes)) {
                    if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] type-skip name="${parsed.name}" firm="${finalFirm}" matched="${matchedType}" selected=${selectedTypes.join(",")} site=${firmWebsite}`);
                    continue;
                  }
                }
                const ruleType = isValidInvestorType(matchedType)
                  ? matchedType!
                  : selectedTypes[0] || "VC Firm";

                const combinedText = `${finalFirm} ${item.title ?? ""} ${item.snippet ?? ""} ${pageMeta.summaryText || ""}`;
                if (isNonInvestorBusiness(siteDomain, finalFirm, combinedText)) {
                  if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] noninvestor-skip name="${parsed.name}" firm="${finalFirm}"`);
                  continue;
                }
                if (!isNicheRelevant(combinedText, config.niches)) {
                  if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] niche-skip name="${parsed.name}" firm="${finalFirm}"`);
                  continue;
                }
                const ruleStages = pageMeta.stages || extractStagesFromText(snippetText);
                const ruleSectors = pageMeta.sectors || extractSectorsFromText(snippetText);
                const ruleCheck = pageMeta.checkSize || extractCheckSizeFromText(snippetText);

                // Email is mandatory: resolve before saving
                let resolvedEmail: string | null = null;
                let resolvedEmailSource: string | null = null;
                let resolvedEmailStatus: string | null = null;
                let resolvedEmailVerified = 0;
                try {
                  const snippetEmails = extractEmailsFromText(item.snippet);
                  if (snippetEmails.length > 0) {
                    const directEmail = snippetEmails[0];
                    if (
                      isContactableInvestorEmail(directEmail, siteDomain, { rowKind: "person", firstName, lastName }) &&
                      emailMatchesPersonName(directEmail, firstName, lastName) &&
                      (!isAngelMode || personalishMailbox(directEmail))
                    ) {
                      const check = await verifyEmailAddress(directEmail, { smtpCheck: verifySmtp });
                      if (check.valid) {
                        resolvedEmail = directEmail;
                        resolvedEmailSource = "web_snippet";
                        resolvedEmailStatus = check.status;
                        resolvedEmailVerified = 1;
                      }
                    }
                  }
                  if (!resolvedEmail) {
                    const emailRes = await withTimeout(
                      findEmailForPerson({
                        websiteUrl: firmWebsite,
                        firstName,
                        lastName,
                        allowPatternFallback: includeEmailPatterns,
                        verifySmtp,
                        requireNameMatch: true,
                        prefetchedPages: pages,
                      }),
                      12_000,
                      null,
                    );
                    if (
                      emailRes &&
                      emailRes.verified &&
                      isContactableInvestorEmail(emailRes.email, siteDomain, { rowKind: "person", firstName, lastName }) &&
                      emailMatchesPersonName(emailRes.email, firstName, lastName) &&
                      (!isAngelMode || personalishMailbox(emailRes.email))
                    ) {
                      resolvedEmail = emailRes.email;
                      resolvedEmailSource = emailRes.source;
                      resolvedEmailStatus = emailRes.emailStatus;
                      resolvedEmailVerified = emailRes.verified ? 1 : 0;
                    }
                  }
                } catch {}

                if (!resolvedEmail) {
                  if (process.env.LEAD_DEBUG) console.log(`[twitter-xray-debug] noemail-skip name="${parsed.name}" firm="${finalFirm}" site=${firmWebsite}`);
                  stats.noEmail++;
                  continue;
                }

                // Pitch-form detection: required before saving only when the
                // user filters by it; otherwise reuse a cached result or run
                // it in the background AFTER the lead is saved.
                let pitchInfo: PitchFormResult = pitchDefault();
                if (pitchCache.has(firmWebsite)) {
                  pitchInfo = pitchCache.get(firmWebsite)!;
                } else if (onlyWithPitchForm) {
                  pitchInfo = await withTimeout(
                    detectPitchFormForSite(firmWebsite, pages, { probeMissing: true }),
                    8_000,
                    pitchDefault(),
                  );
                  pitchCache.set(firmWebsite, pitchInfo);
                }
                if (onlyWithPitchForm && !pitchInfo.hasPitchForm) continue;

                const leadId = await insertLeadRecord(
                  {
                    sessionId,
                    userId,
                    sourceType: "twitter_xray",
                    niche: q.niche,
                    city,
                    country: q.country,
                    name: parsed.name,
                    phone: pageMeta.phone,
                    website: firmWebsite,
                    rating: null,
                    reviewsCount: null,
                    address: finalFirm,
                    email: resolvedEmail,
                    emailVerified: resolvedEmailVerified,
                    emailSource: resolvedEmailSource,
                    emailStatus: resolvedEmailStatus,
                    mapsUrl: null,
                    pitchFormUrl: pitchInfo.pitchFormUrl,
                    hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
                    roleTitle: finalRole,
                    firmName: finalFirm,
                    linkedinUrl: profileUrl,
                    investorType: aiFields?.investorType || ruleType,
                    stages: aiFields?.stages || ruleStages,
                    sectors: aiFields?.sectors || ruleSectors || (config.niches.join(", ") || null),
                    checkSize: ruleCheck,
                    geoFocus,
                    bio: aiFields?.summary || item.snippet || null,
                  },
                  sessionId,
                  state,
                  globalSeen,
                );
                if (leadId != null) {
                  stats.saved++;
                  if (firmWebsite && !pitchInfo.hasPitchForm) schedulePitchDetection(leadId, firmWebsite);
                }
            }
          } catch (qErr: any) {
            // A single bad query must never kill the whole run.
            console.log(`[twitter-xray] query skipped (${String(q.query).slice(0, 60)}): ${String(qErr?.message ?? qErr).slice(0, 120)}`);
          }
        }),
      ),
    );

    if (shouldFinalize) await finalizeSession(sessionId, state);
    console.log(`[twitter-xray] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount} | stats=${JSON.stringify(stats)}`);
  } catch (err: any) {
    console.error(`[twitter-xray] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) {
      if (state.leadsCount > 0) await finalizeSession(sessionId, state);
      else await finalizeSession(sessionId, state, err?.message ?? "X (Twitter) X-Ray scrape failed");
    }
  }
}
