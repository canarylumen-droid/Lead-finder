import { chromium, type Browser } from "playwright-chromium";
import pLimit from "p-limit";
import * as cheerio from "cheerio";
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
  fetchPage,
  extractAllEmailsFromHtml,
  findEmailForPerson,
  verifyEmailAddress,
  isFirmWebsite,
} from "./email-finder.js";
import { detectPitchFormForSite } from "./pitch-detector.js";
import {
  extractMetadataFromPages,
  extractGeoFocusFromText,
  ALL_INVESTOR_TYPES,
} from "./investor-classifier.js";
import { enrichLeadWithAI } from "./ai-enricher.js";

export interface VcWebsitesConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  investorTypes?: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  firmUrls: string[];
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

const SKIP_DISCOVERY_HOSTS = [
  "linkedin.com", "crunchbase.com", "angel.co", "wellfound.com", "pitchbook.com",
  "wikipedia.org", "forbes.com", "techcrunch.com", "bloomberg.com", "businessinsider.com",
  "signal.nfx.com", "openvc.app", "builtin.com", "clutch.co", "yelp.com",
  "facebook.com", "twitter.com", "x.com", "instagram.com", "youtube.com",
  "bing.com", "google.com", "duckduckgo.com", "microsoft.com", "reddit.com",
  "geeksforgeeks.org", "investopedia.com", "coursera.org", "medium.com", "substack.com",
  "github.com", "slideshare.net", "scribd.com", "hubspot.com", "carta.com",
  "prnewswire.com", "businesswire.com", "globenewswire.com", "finsmes.com", "vcnewsdaily.com",
];

const ROLE_KEYWORDS =
  /\b(managing partner|general partner|founding partner|partner|principal|vice president|vp|associate|director|analyst|investor|founder|co-founder|chair|venture partner|operating partner|entrepreneur in residence|eir|head of)\b/i;

const TEAM_PATHS = [
  "/team",
  "/people",
  "/partners",
  "/investment-team",
  "/who-we-are",
  "/about",
  "/about-us",
  "/leadership",
  "/contact",
  "/contact-us",
];

function normalizeSiteUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    return u.origin;
  } catch {
    return null;
  }
}

const GENERIC_FIRM_TITLES =
  /^(home|welcome|index|about|about us|contact|contact us|team|partners|404|page not found|access denied|just a moment|official website)$/i;

export function deriveFirmName($: cheerio.CheerioAPI, origin: string): string {
  const og = $('meta[property="og:site_name"]').attr("content")?.trim();
  if (og && og.length >= 2 && og.length <= 60 && !GENERIC_FIRM_TITLES.test(og)) return og;
  const title = $("title").first().text().trim();
  if (title) {
    const parts = title.split(/[|\-–—:·]/).map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.length >= 2 && part.length <= 60 && !GENERIC_FIRM_TITLES.test(part)) {
        return part;
      }
    }
  }
  const slug = new URL(origin).hostname.replace(/^www\./, "").split(".")[0];
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : origin;
}

export interface ParsedTeamMember {
  name: string;
  firstName: string;
  lastName: string;
  roleTitle: string | null;
  linkedinUrl: string | null;
  email: string | null;
}

// Words that show up in team-card headings but are NOT part of a person's name
// — CTA buttons, nav labels, page titles and job titles all get scraped as
// "team members" otherwise ("Get Involved", "How We Invest", "Chief Financial
// Officer", "Pitch Deck Analysis"…).
const NON_NAME_WORDS = new Set([
  // CTA / nav
  "get", "got", "how", "we", "us", "our", "your", "the", "and", "or", "of", "to", "in",
  "for", "with", "join", "learn", "more", "read", "view", "meet", "contact", "pitch",
  "submit", "deck", "apply", "start", "book", "demo", "subscribe", "download",
  "newsletter", "involved", "match", "matches", "sign", "up", "login", "register",
  "home", "about", "services", "solutions", "careers", "pricing", "faq", "news",
  "press", "events", "webinars", "resources", "blog", "search", "menu", "next",
  "previous", "back", "continue", "save", "share", "follow", "tweet", "listen",
  // analysis / marketing phrases that read like names
  "analysis", "calculator", "framework", "ceiling", "growth", "ceiling", "insights",
  "report", "guide", "checklist", "template", "examples", "strategies", "strategy",
  "practices", "practise", "plays", "playbook", "framework", "canvas",
  // titles & credentials
  "chief", "officer", "financial", "president", "director", "manager", "head",
  "partner", "partners", "vp", "vice", "chairman", "chair", "executive", "owner",
  "lead", "founder", "cofounder", "co", "founding", "managing", "operating",
  "marketing", "sales", "talent", "people", "growth", "product", "legal",
  "strategy", "communications", "relations", "board", "member", "advisor",
  "intern", "team", "staff", "contact",
  // firm words that leak into cards
  "capital", "ventures", "venture", "group", "fund", "funds", "holdings",
  "syndicate", "institute", "studio", "labs", "inc", "llc", "ltd", "company",
  "investing", "invest", "investor", "investors", "investment", "investments", "nexus",
  "founders", "bio", "hub", "space", "collective", "club", "association",
  "ecosystem", "community", "network", "platform", "accelerator", "program",
  "portfolio", "companies", "company", "startup", "startups", "ventures",
]);

export function isLikelyPersonName(text: string): boolean {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length < 4 || cleaned.length > 48) return false;
  if (/[@\d/\\|{}[\]<>]/.test(cleaned)) return false;
  const words = cleaned.split(" ");
  if (words.length < 2 || words.length > 4) return false;
  if (/^(our team|about us|learn more|read more|contact us|get in touch|join us|view bio|meet the|pitch us|submit deck)$/i.test(cleaned)) {
    return false;
  }
  if (!words.every((w) => /^[A-Z][a-zA-Z'’.-]{0,20}$/.test(w))) return false;
  // Every word must look like a name word — reject CTA/nav/title phrases.
  return !words.some((w) => NON_NAME_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, "")));
}

// Marketing / CTA phrases that are never a real firm name — used to reject
// firm-level leads derived from page titles like "The Best Pitch Deck Examples".
const JUNK_PHRASE_WORDS = new Set([
  "get", "got", "how", "learn", "more", "read", "join", "subscribe", "download",
  "newsletter", "pitch", "deck", "submit", "apply", "examples", "example",
  "analysis", "calculator", "framework", "involved", "matches", "match", "best",
  "free", "tools", "tool", "template", "templates", "scripts", "checklist",
  "guide", "report", "insights", "playbook", "outreach", "cold", "webinar",
  "webinars", "signup", "demo", "book", "schedule", "estimate", "pricing",
  "contact", "about", "services", "solutions", "careers", "questions", "answers",
  "list", "sheet", "sheets", "spreadsheet", "database", "directory", "sample",
  "samples", "swipe", "file", "doc", "docs", "airtable",
]);

export function looksLikeJunkPhrase(text: string | null | undefined): boolean {
  if (!text) return false;
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.length < 2) return false; // single words are fine ("Signal", "Antler")
  return words.some((w) => JUNK_PHRASE_WORDS.has(w));
}

export function extractTeamMembers($: cheerio.CheerioAPI): ParsedTeamMember[] {
  const seen = new Set<string>();
  const members: ParsedTeamMember[] = [];

  // Look for cards/containers holding a LinkedIn /in/ link or a heading + role keyword
  $("div, li, article, section").each((_, el) => {
    const $el = $(el);
    // Skip huge page wrappers
    if ($el.find("div, li, article").length > 18) return;

    const liHref = $el.find('a[href*="linkedin.com/in/"]').first().attr("href") || null;
    const mailHref = $el.find('a[href^="mailto:"]').first().attr("href") || null;
    const cardText = $el.text().replace(/\s+/g, " ").trim();
    if (!cardText || cardText.length > 350) return;

    const heading =
      $el.find("h2, h3, h4, h5, strong").first().text().replace(/\s+/g, " ").trim() ||
      $el.find("a").first().text().replace(/\s+/g, " ").trim();

    if (!heading || !isLikelyPersonName(heading)) return;

    const roleMatch = cardText.replace(heading, "").trim();
    const hasRole = ROLE_KEYWORDS.test(roleMatch);
    if (!hasRole && !liHref) return;

    const key = heading.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const parts = heading.split(" ");
    const firstName = parts[0] ?? "";
    const lastName = parts.slice(1).join(" ");

    let roleTitle: string | null = null;
    if (hasRole) {
      const m = roleMatch.match(ROLE_KEYWORDS);
      // Try extracting concise role line
      const lines = $el
        .find("p, span, div")
        .map((__, c) => $(c).text().replace(/\s+/g, " ").trim())
        .get()
        .filter((t) => t && t !== heading && t.length <= 65 && ROLE_KEYWORDS.test(t));
      roleTitle = lines[0] ?? (m ? m[0] : null);
    }

    const email = mailHref
      ? mailHref.replace(/^mailto:/i, "").split(/[?#]/)[0].trim().toLowerCase()
      : null;

    members.push({
      name: heading,
      firstName,
      lastName,
      roleTitle,
      linkedinUrl: liHref ? liHref.split("?")[0] : null,
      email: email && email.includes("@") ? email : null,
    });
  });

  return members;
}

async function discoverVcFirmUrls(
  browser: Browser,
  query: string,
  maxUrls = 15,
): Promise<string[]> {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    locale: "en-US",
  });
  const urls = new Set<string>();
  try {
    const page = await context.newPage();
    await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,mp4,mp3,ico}", (r) => r.abort());
    const searchUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(query)}`;
    await withTimeout(page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 20_000 }), 25_000, null);
    await sleep(1_200);

    const isChallenge = await page.evaluate(() => {
      const body = document.body?.innerText?.toLowerCase() || "";
      return body.includes("verify you are human") || body.includes("captcha");
    }).catch(() => false);
    if (isChallenge) return [];

    const hrefs = await page.evaluate(() => {
      const out: string[] = [];
      document.querySelectorAll("div.algo h3 a, div.algo a[href^='http']").forEach((el) => {
        const href = el.getAttribute("href") || "";
        if (href && !href.includes("yahoo.com")) out.push(href.trim());
      });
      return out;
    });

    for (const raw of hrefs) {
      if (urls.size >= maxUrls) break;
      try {
        const u = new URL(raw);
        const host = u.hostname.toLowerCase();
        if (SKIP_DISCOVERY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) continue;
        if (isFirmWebsite(u.origin)) urls.add(u.origin);
      } catch {}
    }
  } catch {
  } finally {
    await context.close().catch(() => {});
  }
  return Array.from(urls);
}

export async function runVcWebsiteScrape(config: VcWebsitesConfig): Promise<void> {
  const {
    sessionId, userId, niches, investorTypes = [], cities, cityCountryMap,
    firmUrls, targetVolume, includeEmailPatterns, onlyWithPitchForm, verifySmtp, aiEnrich,
  } = config;
  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const selectedTypes = (investorTypes ?? []).filter(Boolean);
  const strictTypes = selectedTypes.length > 0 && selectedTypes.length < ALL_INVESTOR_TYPES.length;
  const isAngelMode = selectedTypes.some((t) => /angel/i.test(t));
  const isMicroVcMode = selectedTypes.some((t) => /micro\s*vc|micro venture/i.test(t));
  const roleMailbox = (e: string) => /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);
  const personalishMailbox = (e: string) => !roleMailbox(e);

  let browser: Browser | null = null;
  try {
    const targetOrigins = new Set<string>();
    for (const raw of firmUrls) {
      const norm = normalizeSiteUrl(raw);
      if (norm) targetOrigins.add(norm);
    }

    // Discover additional VC / investor firm URLs when no explicit firmUrls were given
    const searchKeywords = niches.length > 0 ? niches : investorTypes;
    if (firmUrls.length === 0 && searchKeywords.length > 0) {
      browser = await chromium.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
      });

      const cityList = cities.length > 0 ? cities : [""];
      const typeFilter = investorTypes.length > 0
        ? investorTypes.slice(0, 8).map((t) => `"${t}"`).join(" OR ")
        : `"venture capital" OR "seed fund"`;
      const queries: Array<{ query: string; city: string; country: string }> = [];
      for (const kw of searchKeywords) {
        for (const city of cityList) {
          const base = isAngelMode
            ? [
                `"angel investor" "${kw}" ${city} ("portfolio" OR "email" OR "contact")`,
                `"individual angel investor" "${kw}" ${city} ("about" OR "investments")`,
                `"operator angel" "${kw}" ${city} "startup investor"`,
              ]
            : isMicroVcMode
            ? [
                `"micro vc fund" "${kw}" ${city} ("team" OR "partners" OR "pitch")`,
                `"pre-seed micro fund" "${kw}" ${city} "contact"`,
              ]
            : [`${kw} (${typeFilter}) ${city}`];
          for (const q of base) {
            queries.push({
              query: q.trim(),
              city: city || "Global",
              country: city ? (cityCountryMap[city] ?? "Global") : "Global",
            });
          }
        }
      }

      const discLimit = pLimit(6);
      await Promise.all(
        queries.slice(0, 20).map((q) =>
          discLimit(async () => {
            if (cancelledSessions.has(sessionId)) return;
            const found = await discoverVcFirmUrls(browser!, q.query, 12);
            found.forEach((u) => targetOrigins.add(u));
          }),
        ),
      );
      await browser.close().catch(() => {});
      browser = null;
    }

    console.log(`[vc-sites] session=${sessionId} | firms=${targetOrigins.size} | target=${targetVolume}`);

    const siteLimit = pLimit(12);
    const emailLimit = pLimit(60);
    const nicheLabel = niches[0] || "VC Firm";
    const defaultCity = cities[0] || "Global";
    const defaultCountry = cities[0] ? (cityCountryMap[cities[0]] ?? "Global") : "Global";

    await Promise.all(
      Array.from(targetOrigins).map((origin) =>
        siteLimit(async () => {
          if (cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume) return;
          if (await waitIfPaused(sessionId, state)) return;

          const pages = await Promise.allSettled(
            [origin, ...TEAM_PATHS.slice(0, 6).map((p) => `${origin}${p}`)].map(async (u) => ({
              url: u,
              html: await fetchPage(u, 5000),
            })),
          );

          const fetchedPages: Array<{ url: string; html: string | null }> = [];
          let firmName = new URL(origin).hostname.replace(/^www\./, "");
          let description: string | null = null;
          const allMembers: ParsedTeamMember[] = [];
          const siteEmails = new Set<string>();

          for (const res of pages) {
            if (res.status !== "fulfilled") continue;
            fetchedPages.push(res.value);
            if (!res.value.html) continue;
            const $ = cheerio.load(res.value.html);
            if (res.value.url === origin) {
              firmName = deriveFirmName($, origin);
              // Page titles like "The Best Pitch Deck Examples" are not firms —
              // drop the whole site instead of saving junk leads.
              if (looksLikeJunkPhrase(firmName)) return;
              description =
                $('meta[name="description"]').attr("content")?.trim() ||
                $('meta[property="og:description"]').attr("content")?.trim() ||
                null;
            }
            extractAllEmailsFromHtml(res.value.html).forEach((e) => siteEmails.add(e));
            allMembers.push(...extractTeamMembers($));
          }

          const pitchInfo = await detectPitchFormForSite(origin, fetchedPages);
          if (onlyWithPitchForm && !pitchInfo.hasPitchForm) return;

          const ruleMeta = extractMetadataFromPages(fetchedPages, origin, {
            investorType: investorTypes[0] || "VC Firm",
            sectors: niches.join(", ") || null,
            candidates: selectedTypes,
          });

          const geoFocus = extractGeoFocusFromText(ruleMeta.summaryText);
          if (config.onlyGlobalFounders && geoFocus === "regional") return;
          if (strictTypes && ruleMeta.classified) {
            const wanted = selectedTypes.map((t) => t.toLowerCase());
            const got = (ruleMeta.investorType || "").toLowerCase();
            const typeMatch = wanted.some((t) => got === t || got.includes(t) || t.includes(got) || (t.includes("angel") && got.includes("angel")) || (t.includes("micro") && got.includes("micro")));
            if (!typeMatch && !(isAngelMode && /angel|individual|operator/i.test(got))) return;
          }
          if (isAngelMode && !/angel/i.test(ruleMeta.investorType || "") && !/fund|capital|partners|venture/i.test(firmName)) {
            ruleMeta.investorType = "Angel Investor";
          }

          // Deduplicate extracted members by lowercase name
          const uniqueMembers = new Map<string, ParsedTeamMember>();
          for (const m of allMembers) {
            const key = m.name.toLowerCase();
            const prev = uniqueMembers.get(key);
            if (!prev || (!prev.linkedinUrl && m.linkedinUrl) || (!prev.email && m.email)) {
              uniqueMembers.set(key, m);
            }
          }

          if (uniqueMembers.size > 0) {
            for (const m of Array.from(uniqueMembers.values())) {
              if (cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume) break;
              if (isAngelMode && /capital|ventures|fund|partners|group|llc|ltd|inc\.|management/i.test(m.name) && !m.email) continue;

              let aiFields = null;
              if (aiEnrich && description) {
                aiFields = await enrichLeadWithAI({
                  name: m.name,
                  headline: `${m.roleTitle ?? "Investor"} at ${firmName}`,
                  firmName,
                  bio: description,
                  sourceType: "vc_websites",
                });
              }

              const leadId = await insertLeadRecord(
                {
                  sessionId,
                  userId,
                  sourceType: "vc_websites",
                  niche: nicheLabel,
                  city: defaultCity,
                  country: defaultCountry,
                  name: m.name,
                  phone: ruleMeta.phone,
                  website: origin,
                  rating: null,
                  reviewsCount: null,
                  address: firmName,
                  email: null,
                  emailVerified: 0,
                  emailSource: null,
                  emailStatus: null,
                  mapsUrl: null,
                  pitchFormUrl: pitchInfo.pitchFormUrl,
                  hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
                  roleTitle: aiFields?.roleTitle || m.roleTitle || "Partner / Team",
                  firmName: aiFields?.firmName || firmName,
                  linkedinUrl: m.linkedinUrl || ruleMeta.linkedinUrl,
                  twitterUrl: ruleMeta.twitterUrl,
                  crunchbaseUrl: ruleMeta.crunchbaseUrl,
                  angellistUrl: ruleMeta.angellistUrl,
                  investorType: aiFields?.investorType || ruleMeta.investorType,
                  stages: aiFields?.stages || ruleMeta.stages,
                  sectors: aiFields?.sectors || ruleMeta.sectors,
                  checkSize: ruleMeta.checkSize,
                  geoFocus,
                  bio: aiFields?.summary || description,
                },
                sessionId,
                state,
                globalSeen,
              );

              if (!leadId) continue;

              const memberEmail = m.email && (!isAngelMode || personalishMailbox(m.email)) ? m.email : null;
              if (memberEmail) {
                const knownEmail = memberEmail;
                emailLimit(async () => {
                  const check = await verifyEmailAddress(knownEmail, { smtpCheck: verifySmtp });
                  await updateLeadEmail(leadId, sessionId, state, knownEmail, check.valid, "team_page", check.status);
                }).catch(() => {});
              } else {
                emailLimit(async () => {
                  const emailRes = await withTimeout(
                    findEmailForPerson({
                      websiteUrl: origin,
                      firstName: m.firstName,
                      lastName: m.lastName,
                      allowPatternFallback: includeEmailPatterns,
                      verifySmtp,
                    }),
                    15_000,
                    null,
                  );
                  if (emailRes) {
                    await updateLeadEmail(leadId, sessionId, state, emailRes.email, emailRes.verified, emailRes.source, emailRes.emailStatus);
                  } else {
                    markLeadEmailFailed(leadId);
                  }
                }).catch(() => {});
              }
            }
          } else {
            // Save firm-level lead
            const allEmails = Array.from(siteEmails);
            const personalEmail = allEmails.find((e) => personalishMailbox(e)) || null;
            const roleEmail = allEmails.find((e) => /^(pitch|deals|invest|founders|submit|partner)@/i.test(e)) || allEmails.find((e) => roleMailbox(e)) || allEmails[0] || null;
            const bestSiteEmail = isAngelMode ? personalEmail : (personalEmail || roleEmail);

            // Reject CTA/marketing page titles masquerading as firm names
            if (looksLikeJunkPhrase(firmName)) return;
            const nameLooksPerson = /^[A-Z][a-z]+(?:\s+[A-Z][a-z'.-]+){1,3}$/.test((firmName || "").trim());
            if (isAngelMode && !personalEmail && !(pitchInfo.hasPitchForm && nameLooksPerson)) return;

            const derivedNameFromEmail = personalEmail ? personalEmail.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim() : "";
            const leadName = (isAngelMode && !nameLooksPerson && derivedNameFromEmail.split(" ").length >= 2) ? derivedNameFromEmail : firmName;
            const leadId = await insertLeadRecord(
              {
                sessionId,
                userId,
                sourceType: "vc_websites",
                niche: nicheLabel,
                city: defaultCity,
                country: defaultCountry,
                name: leadName,
                phone: ruleMeta.phone,
                website: origin,
                rating: null,
                reviewsCount: null,
                address: firmName,
                email: null,
                emailVerified: 0,
                emailSource: null,
                emailStatus: null,
                mapsUrl: null,
                pitchFormUrl: pitchInfo.pitchFormUrl,
                hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
                roleTitle: pitchInfo.formKind ? `${ruleMeta.investorType} (${pitchInfo.formKind})` : ruleMeta.investorType,
                firmName,
                linkedinUrl: ruleMeta.linkedinUrl,
                twitterUrl: ruleMeta.twitterUrl,
                crunchbaseUrl: ruleMeta.crunchbaseUrl,
                angellistUrl: ruleMeta.angellistUrl,
                investorType: ruleMeta.investorType,
                stages: ruleMeta.stages,
                sectors: ruleMeta.sectors,
                checkSize: ruleMeta.checkSize,
                geoFocus,
                bio: description,
              },
              sessionId,
              state,
              globalSeen,
            );

            if (leadId && bestSiteEmail) {
              emailLimit(async () => {
                const check = await verifyEmailAddress(bestSiteEmail, { smtpCheck: verifySmtp });
                await updateLeadEmail(leadId, sessionId, state, bestSiteEmail, check.valid, "website_scraped", check.status);
              }).catch(() => {});
            }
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
    console.log(`[vc-sites] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[vc-sites] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) await finalizeSession(sessionId, state, err?.message ?? "VC websites scrape failed");
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
