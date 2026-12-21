import { chromium, type Browser } from "playwright-chromium";
import pLimit from "p-limit";
import {
  cancelledSessions,
  waitIfPaused,
  loadGlobalSeen,
  insertLeadRecord,
  updateLeadEmail,
  markLeadEmailFailed,
  finalizeSession,
  withTimeout,
  sleep,
  type SessionState,
} from "./shared-session.js";
import {
  findEmailForPerson,
  isFirmWebsite,
  isValidEmail,
  verifyEmailAddress,
} from "./email-finder.js";
import { detectPitchFormForSite, type PitchFormResult } from "./pitch-detector.js";
import {
  classifyInvestorType,
  extractCheckSizeFromText,
  extractSectorsFromText,
  extractStagesFromText,
  extractGeoFocusFromText,
  matchInvestorRule,
  ALL_INVESTOR_TYPES,
  UNCLASSIFIED_LABEL,
} from "./investor-classifier.js";
import { enrichLeadWithAI } from "./ai-enricher.js";

export interface LinkedinXrayConfig {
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
  "linkedin.com", "facebook.com", "twitter.com", "x.com", "instagram.com",
  "youtube.com", "crunchbase.com", "wikipedia.org", "bloomberg.com", "forbes.com",
  "yahoo.com", "bing.com", "google.com", "glassdoor.com", "indeed.com",
];

function parseLinkedinTitle(rawTitle: string): {
  name: string;
  roleTitle: string | null;
  firmName: string | null;
} | null {
  const cleaned = rawTitle
    .replace(/\s*\|\s*LinkedIn\s*$/i, "")
    .replace(/\.\.\.$/, "")
    .trim();
  if (!cleaned) return null;

  // Common formats:
  // "Jane Doe - General Partner at Acme Ventures"
  // "Jane Doe - Managing Partner - Acme Ventures"
  const dashParts = cleaned.split(/\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean);
  const name = dashParts[0] || "";
  if (!name || name.length < 3 || name.length > 60) return null;

  let roleTitle: string | null = null;
  let firmName: string | null = null;

  if (dashParts.length >= 2) {
    const rest = dashParts.slice(1).join(" - ");
    const atMatch = rest.match(/^(.+?)\s+(?:at|@)\s+([^|·,]+?)(?:\s*[|·].*)?$/i);
    if (atMatch) {
      roleTitle = atMatch[1].trim();
      firmName = atMatch[2].trim();
    } else if (dashParts.length >= 3) {
      roleTitle = dashParts[1];
      firmName = dashParts[2].split(/[|·]/)[0].trim();
    } else {
      roleTitle = rest.split(/[|·]/)[0].trim();
    }
  }

  return { name, roleTitle, firmName };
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

async function findFirmWebsite(browser: Browser, firmName: string): Promise<string | null> {
  if (!firmName || firmName.length < 2) return null;
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    locale: "en-US",
  });
  try {
    const page = await context.newPage();
    await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,mp4,mp3,ico}", (r) => r.abort());
    const q = `"${firmName}" official website`;
    await withTimeout(
      page.goto(`https://search.yahoo.com/search?p=${encodeURIComponent(q)}`, {
        waitUntil: "domcontentloaded",
        timeout: 15_000,
      }),
      12_000,
      null,
    );
    await sleep(300);
    const hrefs = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("div.algo h3 a"))
        .map((a) => a.getAttribute("href") || "")
        .filter(Boolean);
    });
    for (const h of hrefs) {
      try {
        const u = new URL(h);
        const host = u.hostname.toLowerCase();
        if (SKIP_COMPANY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) continue;
        if (isFirmWebsite(u.origin)) return u.origin;
      } catch {}
    }
    return null;
  } catch {
    return null;
  } finally {
    await context.close().catch(() => {});
  }
}

function buildXrayQueries(config: LinkedinXrayConfig): Array<{ query: string; niche: string; city: string; country: string }> {
  const keywords = config.niches.length > 0
    ? config.niches
    : config.investorTypes && config.investorTypes.length > 0
      ? config.investorTypes
      : ["Venture Capital", "Angel Investor"];
  const roles = config.roles.length > 0 ? config.roles : [""];
  const cities = config.cities.length > 0 ? config.cities : [""];
  const isAngelMode = (config.investorTypes ?? []).some((t) => /angel/i.test(t));

  const queries: Array<{ query: string; niche: string; city: string; country: string }> = [];
  const seen = new Set<string>();
  const push = (query: string, niche: string, city: string, country: string) => {
    const q = query.replace(/\s+/g, " ").trim();
    const k = q.toLowerCase();
    if (!q || seen.has(k) || queries.length >= 140) return;
    seen.add(k);
    queries.push({ query: q, niche, city, country });
  };

  for (const kw of keywords) {
    for (const role of roles) {
      for (const city of cities) {
        const loc = city ? `"${city}"` : "";
        const rolePart = role ? `"${role}"` : "";
        push(`site:linkedin.com/in "${kw}" ${rolePart} ${loc}`.trim(), role ? `${kw} - ${role}` : kw, city || "Global", city ? (config.cityCountryMap[city] ?? "Global") : "Global");
        push(`site:linkedin.com/in "${kw}" ${rolePart} ${loc} "investor" "contact"`.trim(), role ? `${kw} - ${role}` : kw, city || "Global", city ? (config.cityCountryMap[city] ?? "Global") : "Global");
        if (isAngelMode || /angel/i.test(kw)) {
          push(`site:linkedin.com/in "angel investor" "${kw}" ${loc}`.trim(), `${kw} - Angel`, city || "Global", city ? (config.cityCountryMap[city] ?? "Global") : "Global");
          push(`site:linkedin.com/in "operator angel" "${kw}" ${loc}`.trim(), `${kw} - Operator Angel`, city || "Global", city ? (config.cityCountryMap[city] ?? "Global") : "Global");
        }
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

async function huntPersonEmailInWebSnippets(
  browser: Browser,
  name: string,
  hint: string,
): Promise<string | null> {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    locale: "en-US",
  });
  try {
    const page = await context.newPage();
    await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,mp4,mp3,ico}", (r) => r.abort());
    const q = `"${name}" "${hint}" email OR "@"`;
    await withTimeout(
      page.goto(`https://search.yahoo.com/search?p=${encodeURIComponent(q)}`, {
        waitUntil: "domcontentloaded",
        timeout: 10_000,
      }),
      17_000,
      null,
    );
    await sleep(300);
    const text = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("div.algo"))
        .map((d) => d.textContent || "")
        .join(" \n ");
    });
    const emails = extractEmailsFromText(text);
    const first = name.split(/\s+/)[0]?.toLowerCase() ?? "";
    const last = name.split(/\s+/).slice(-1)[0]?.toLowerCase() ?? "";
    emails.sort((a, b) => {
      const aMatch = (first && a.includes(first) ? 2 : 0) + (last && a.includes(last) ? 2 : 0);
      const bMatch = (first && b.includes(first) ? 2 : 0) + (last && b.includes(last) ? 2 : 0);
      return bMatch - aMatch;
    });
    return emails[0] ?? null;
  } catch {
    return null;
  } finally {
    await context.close().catch(() => {});
  }
}

export async function runLinkedinXrayScrape(config: LinkedinXrayConfig): Promise<void> {
  const {
    sessionId, userId, targetVolume, includeEmailPatterns,
    onlyWithPitchForm, verifySmtp, aiEnrich,
  } = config;
  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const selectedTypes = (config.investorTypes ?? []).filter(Boolean);
  const strictTypes = selectedTypes.length > 0 && selectedTypes.length < ALL_INVESTOR_TYPES.length;
  const isAngelMode = selectedTypes.some((t) => /angel/i.test(t));
  const roleMailbox = (e: string) => /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);
  const personalishMailbox = (e: string) => !roleMailbox(e);
  const firmSiteCache = new Map<string, string | null>();
  const pitchCache = new Map<string, PitchFormResult>();

  let browser: Browser | null = null;

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox", "--disable-setuid-sandbox",
        "--disable-dev-shm-usage", "--disable-gpu",
      ],
    });

    const queries = buildXrayQueries(config);
    console.log(`[linkedin-xray] session=${sessionId} | queries=${queries.length} | target=${targetVolume}`);

    const queryLimit = pLimit(6);
    const firmLookupLimit = pLimit(8);
    const emailLimit = pLimit(50);
    const seenUrls = new Set<string>();

    await Promise.all(
      queries.map((q) =>
        queryLimit(async () => {
          if (cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume) return;
          if (await waitIfPaused(sessionId, state)) return;

          const context = await browser!.newContext({
            userAgent:
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            locale: "en-US",
          });

          try {
            const page = await context.newPage();
            await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,mp4,mp3,ico}", (r) => r.abort());

            let nextUrl: string | null = `https://search.yahoo.com/search?p=${encodeURIComponent(q.query)}`;
            let pageNum = 0;

            while (nextUrl && pageNum < 8 && state.leadsCount < targetVolume && !cancelledSessions.has(sessionId)) {
              if (await waitIfPaused(sessionId, state)) break;
              pageNum++;

              const navOk = await withTimeout(
                page.goto(nextUrl, { waitUntil: "domcontentloaded", timeout: 12_000 }),
                25_000,
                null,
              );
              if (!navOk) break;
              await sleep(400);

              const pageData = await page.evaluate(() => {
                const body = document.body?.innerText?.toLowerCase() || "";
                const blocked =
                  body.includes("verify you are human") ||
                  body.includes("unusual traffic") ||
                  body.includes("captcha");

                const results: Array<{ title: string; href: string; snippet: string }> = [];
                document.querySelectorAll("div.algo").forEach((el) => {
                  const a = el.querySelector('h3 a, a[href*="linkedin.com/in"]');
                  const href = a?.getAttribute("href") || "";
                  const title = el.querySelector("h3")?.textContent?.trim() || a?.textContent?.trim() || "";
                  const snippet = el.querySelector(".compText, p")?.textContent?.trim() || "";
                  if (href.includes("linkedin.com/in") && title) {
                    results.push({ title, href, snippet });
                  }
                });

                const next = document.querySelector("a.next")?.getAttribute("href") || null;
                return { blocked, results, next };
              });

              if (pageData.blocked) {
                console.log(`[linkedin-xray] search challenge encountered on page ${pageNum}, stopping query cleanly`);
                break;
              }
              if (pageData.results.length === 0) break;

              for (const item of pageData.results) {
                if (state.leadsCount >= targetVolume || cancelledSessions.has(sessionId)) break;

                const cleanLinkedin = item.href.split("?")[0];
                if (seenUrls.has(cleanLinkedin)) continue;
                seenUrls.add(cleanLinkedin);

                const parsed = parseLinkedinTitle(item.title);
                if (!parsed) continue;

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
                    sourceType: "linkedin_xray",
                  });
                }

                const finalFirm = aiFields?.firmName || inferredFirm;
                const finalRole = aiFields?.roleTitle || parsed.roleTitle;

                const nameParts = parsed.name.split(/\s+/);
                const firstName = nameParts[0] ?? null;
                const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : null;

                // Resolve firm website (cached) so we can scrape email & check pitch forms
                let firmWebsite: string | null = null;
                if (finalFirm) {
                  const cacheKey = finalFirm.toLowerCase();
                  if (firmSiteCache.has(cacheKey)) {
                    firmWebsite = firmSiteCache.get(cacheKey) ?? null;
                  } else {
                    firmWebsite = await firmLookupLimit(() => findFirmWebsite(browser!, finalFirm));
                    firmSiteCache.set(cacheKey, firmWebsite);
                  }
                }

                let pitchInfo: PitchFormResult = { hasPitchForm: false, pitchFormUrl: null, formKind: null };
                if (firmWebsite) {
                  if (pitchCache.has(firmWebsite)) {
                    pitchInfo = pitchCache.get(firmWebsite)!;
                  } else {
                    pitchInfo = await withTimeout(detectPitchFormForSite(firmWebsite), 10_000, pitchInfo);
                    pitchCache.set(firmWebsite, pitchInfo);
                  }
                }

                if (onlyWithPitchForm && !pitchInfo.hasPitchForm) {
                  continue;
                }

                const snippetEmails = extractEmailsFromText(item.snippet);

                const snippetText = `${item.title} ${item.snippet}`;
                const matchedType = matchInvestorRule(snippetText, selectedTypes);
                const ruleType = matchedType ?? UNCLASSIFIED_LABEL;
                const ruleStages = extractStagesFromText(snippetText);
                const ruleSectors = extractSectorsFromText(snippetText);
                const ruleCheck = extractCheckSizeFromText(snippetText);
                const geoFocus = extractGeoFocusFromText(item.snippet ?? "");

                // In investor mode, keep only profiles that actually look like investors/decision makers.
                if (selectedTypes.length > 0) {
                  const investorSignal = /investor|venture|angel|partner|general partner|managing partner|vc\b|capital|fund|family office|scout|syndicate|startup advisor|lp\b|principal|head of investments/i;
                  const text = `${item.title ?? ""} ${item.snippet ?? ""} ${parsed.firm ?? ""}`;
                  if (!investorSignal.test(text)) continue;
                }

                // Global-founder check
                if (config.onlyGlobalFounders && geoFocus === "regional") continue;

                // Respect the investor types the user picked (skipped when they picked them all)
                if (strictTypes && matchedType) {
                  const wanted = selectedTypes.map((t) => t.toLowerCase());
                  const got = (matchedType || "").toLowerCase();
                  const typeMatch = wanted.some((t) => got === t || got.includes(t) || t.includes(got) || (t.includes("angel") && got.includes("angel")) || (t.includes("micro") && got.includes("micro")));
                  if (!typeMatch && !(isAngelMode && /angel|individual|operator/i.test(got))) continue;
                }

                const leadId = await insertLeadRecord(
                  {
                    sessionId,
                    userId,
                    sourceType: "linkedin_xray",
                    niche: q.niche,
                    city,
                    country: q.country,
                    name: parsed.name,
                    phone: null,
                    website: firmWebsite,
                    rating: null,
                    reviewsCount: null,
                    address: finalFirm,
                    email: null,
                    emailVerified: 0,
                    emailSource: null,
                    emailStatus: null,
                    mapsUrl: null,
                    pitchFormUrl: pitchInfo.pitchFormUrl,
                    hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
                    roleTitle: finalRole,
                    firmName: finalFirm,
                    linkedinUrl: cleanLinkedin,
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

                if (leadId) {
                  emailLimit(async () => {
                    try {
                      if (snippetEmails.length > 0) {
                        const directEmail = snippetEmails[0];
                        if (!isAngelMode || personalishMailbox(directEmail)) {
                          const check = await verifyEmailAddress(directEmail, { smtpCheck: verifySmtp });
                          await updateLeadEmail(leadId, sessionId, state, directEmail, check.valid, "web_snippet", check.status);
                          return;
                        }
                      }

                      if (firmWebsite) {
                        const emailRes = await withTimeout(
                          findEmailForPerson({
                            websiteUrl: firmWebsite,
                            firstName,
                            lastName,
                            allowPatternFallback: includeEmailPatterns,
                            verifySmtp,
                          }),
                          12_000,
                          null,
                        );
                        if (emailRes && (!isAngelMode || personalishMailbox(emailRes.email))) {
                          await updateLeadEmail(leadId, sessionId, state, emailRes.email, emailRes.verified, emailRes.source, emailRes.emailStatus);
                          return;
                        }
                      }

                      const hint = (finalFirm && finalFirm !== "-" && finalFirm.toLowerCase() !== "linkedin")
                        ? finalFirm
                        : (q.niche.split(" - ")[0]?.trim() || "investor");
                      const foundEmail = await firmLookupLimit(() =>
                        withTimeout(huntPersonEmailInWebSnippets(browser!, parsed.name, hint), 12_000, null),
                      );
                      if (foundEmail && (!isAngelMode || personalishMailbox(foundEmail))) {
                        const check = await verifyEmailAddress(foundEmail, { smtpCheck: verifySmtp });
                        await updateLeadEmail(leadId, sessionId, state, foundEmail, check.valid, "web_snippet", check.status);
                        return;
                      }

                      markLeadEmailFailed(leadId);
                    } catch {
                      markLeadEmailFailed(leadId);
                    }
                  }).catch(() => { try { markLeadEmailFailed(leadId); } catch {} });
                }
              }

              nextUrl = pageData.next
                ? (pageData.next.startsWith("http") ? pageData.next : `https://search.yahoo.com${pageData.next}`)
                : null;
            }
          } finally {
            await context.close().catch(() => {});
          }
        }),
      ),
    );

    const drainStart = Date.now();
    while (emailLimit.pendingCount > 0 || emailLimit.activeCount > 0) {
      if (Date.now() - drainStart > 300_000 || cancelledSessions.has(sessionId)) break;
      await sleep(1_000);
    }

    if (shouldFinalize) await finalizeSession(sessionId, state);
    console.log(`[linkedin-xray] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[linkedin-xray] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) await finalizeSession(sessionId, state, err?.message ?? "LinkedIn X-Ray scrape failed");
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
