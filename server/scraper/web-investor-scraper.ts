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
import { deriveFirmName, extractTeamMembers, looksLikeJunkPhrase } from "./vc-website-scraper.js";
import {
  extractMetadataFromPages,
  extractGeoFocusFromText,
} from "./investor-classifier.js";
import { ALL_INVESTOR_TYPES } from "./investor-classifier.js";

export interface WebInvestorConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  stages: string[];
  investorTypes?: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  targetVolume: number;
  includeEmailPatterns: boolean;
  onlyWithPitchForm: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp: boolean;
  /** Shared across sources when running an "All Sources" session. */
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  /** false = don't mark the session finished (another source still runs). */
  finalize?: boolean;
}

const SKIP_HOSTS = [
  "linkedin.com", "crunchbase.com", "angel.co", "wellfound.com", "pitchbook.com",
  "wikipedia.org", "forbes.com", "techcrunch.com", "bloomberg.com", "businessinsider.com",
  "signal.nfx.com", "openvc.app", "builtin.com", "clutch.co", "yelp.com",
  "facebook.com", "twitter.com", "x.com", "instagram.com", "youtube.com",
  "bing.com", "google.com", "duckduckgo.com", "microsoft.com", "reddit.com",
  "geeksforgeeks.org", "investopedia.com", "coursera.org", "medium.com", "substack.com",
  "github.com", "slideshare.net", "scribd.com", "hubspot.com", "carta.com",
  "yahoo.com", "sec.gov", "cbinsights.com", "tracxn.com", "dealroom.co",
  "prnewswire.com", "businesswire.com", "globenewswire.com", "finsmes.com", "vcnewsdaily.com",
];

const INVESTOR_SITE_KEYWORDS =
  /\b(venture capital|venture fund|ventures|seed fund|angel investor|angel group|angel syndicate|family office|solo gp|micro vc|early[- ]stage|pre[- ]seed|portfolio companies|founders|pitch us|submit (?:your )?deck|invest in|operator investor|startup investor|back founders)\b/i;

const CRAWL_PATHS = [
  "/pitch",
  "/pitch-us",
  "/submit",
  "/submit-deck",
  "/apply",
  "/team",
  "/people",
  "/partners",
  "/contact",
  "/contact-us",
  "/about",
];

const MAX_WEB_QUERIES = 120;

function buildWebQueries(config: WebInvestorConfig): Array<{ query: string; niche: string; city: string; country: string }> {
  const sectors = config.niches.length > 0 ? config.niches : ["startup", "technology"];
  const stages = config.stages.length > 0 ? config.stages : ["seed"];
  const types = config.investorTypes && config.investorTypes.length > 0
    ? config.investorTypes
    : ["venture capital", "seed fund", "angel investor"];
  const cities = config.cities.length > 0 ? config.cities : [""];

  const queries: Array<{ query: string; niche: string; city: string; country: string }> = [];
  const seenQ = new Set<string>();
  const pushQ = (query: string, niche: string, city: string) => {
    const q = query.replace(/\s+/g, " ").trim();
    const k = q.toLowerCase();
    if (!q || seenQ.has(k) || queries.length >= MAX_WEB_QUERIES) return;
    seenQ.add(k);
    queries.push({ query: q, niche, city: city || "Global", country: city ? (config.cityCountryMap[city] ?? "Global") : "Global" });
  };

  // Round-robin across investor types so selecting every type actually searches for every type.
  outer: for (const city of cities) {
    for (const invType of types) {
      const t = invType.toLowerCase();
      for (const sector of sectors) {
        const stageStr = stages.slice(0, 2).join(" OR ");
        const templates = t.includes("angel")
          ? [
              `"angel investor" "${sector}" ${city} ("portfolio" OR "investments" OR "contact" OR "email")`,
              `"individual angel investor" "${sector}" ${city} ("about" OR "investments" OR "founder" OR "email")`,
              `"angel syndicate lead" "${sector}" ${city} ("contact" OR "team" OR "apply")`,
              `"operator angel investor" "${sector}" ${stageStr} ${city} ("angel" OR "investor")`,
              `"startup angel" "${sector}" ${city} "invests in" "email"`,
              `"solo angel investor" "${sector}" ${city} "portfolio" "contact"`,
            ]
          : t.includes("micro")
          ? [
              `"micro vc fund" "${sector}" ${stageStr} ${city} ("pitch" OR "apply" OR "team" OR "partners")`,
              `"micro venture capital fund" "${sector}" ${city} ("portfolio" OR "contact" OR "submit deck")`,
              `"pre-seed micro fund" "${sector}" ${city} "pitch us"`,
              `"small VC fund" "${sector}" ${city} "partners" "contact"`,
            ]
          : t.includes("corporate")
          ? [
              `"corporate venture capital" "${sector}" ${city} ("ventures" OR "innovation fund" OR "pitch")`,
              `"corporate vc" "${sector}" ${stageStr} ${city} ("apply" OR "contact" OR "team")`,
              `"strategic venture arm" "${sector}" ${city} "startup investment"`,
            ]
          : [
              `"${invType}" ("pitch us" OR "submit your deck" OR "submit pitch" OR "apply") "${sector}" ${city}`,
              `"${invType}" ("${stageStr}") "${sector}" ("team" OR "partners" OR "contact") ${city}`,
              `"${invType}" "${sector}" ${city} "portfolio" "partner email"`,
            ];
        for (const q of templates) {
          if (queries.length >= MAX_WEB_QUERIES) break outer;
          pushQ(q, sector, city);
        }
      }
    }
  }
  // Global fallback pass when location-limited queries are too narrow
  if (queries.length < 20) {
    for (const invType of types) {
      const t = invType.toLowerCase();
      for (const sector of sectors) {
        if (queries.length >= MAX_WEB_QUERIES) break;
        if (t.includes("angel")) {
          pushQ(`"angel investor" "${sector}" "personal website" "contact"`, sector, "");
          pushQ(`"angel investor" "${sector}" "startup investments" "email"`, sector, "");
        } else {
          pushQ(`"${invType}" "${sector}" "pitch us" "contact"`, sector, "");
        }
      }
    }
  }
  return queries;
}

async function searchWebForInvestorSites(
  browser: Browser,
  query: string,
  maxPages = 6,
): Promise<string[]> {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    locale: "en-US",
  });

  const origins = new Set<string>();
  try {
    const page = await context.newPage();
    await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,mp4,mp3,ico}", (r) => r.abort());

    let nextUrl: string | null = `https://search.yahoo.com/search?p=${encodeURIComponent(query)}`;
    let pageNum = 0;

    while (nextUrl && pageNum < maxPages) {
      pageNum++;
      const ok = await withTimeout(
        page.goto(nextUrl, { waitUntil: "domcontentloaded", timeout: 18_000 }),
        14_000,
        null,
      );
      if (!ok) break;
      await sleep(350);

      const res = await page.evaluate(() => {
        const body = document.body?.innerText?.toLowerCase() || "";
        const blocked = body.includes("verify you are human") || body.includes("captcha");
        const hrefs = Array.from(document.querySelectorAll("div.algo h3 a, div.algo a[href^='http']"))
          .map((a) => a.getAttribute("href") || "")
          .filter(Boolean);
        const next = document.querySelector("a.next")?.getAttribute("href") || null;
        return { blocked, hrefs, next };
      });

      if (res.blocked || res.hrefs.length === 0) break;

      for (const h of res.hrefs) {
        try {
          const u = new URL(h);
          const host = u.hostname.toLowerCase();
          if (SKIP_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) continue;
          if (isFirmWebsite(u.origin)) origins.add(u.origin);
        } catch {}
      }

      nextUrl = res.next
        ? (res.next.startsWith("http") ? res.next : `https://search.yahoo.com${res.next}`)
        : null;
    }
  } catch {
  } finally {
    await context.close().catch(() => {});
  }

  return Array.from(origins);
}

export async function runWebInvestorScrape(config: WebInvestorConfig): Promise<void> {
  const {
    sessionId, userId, targetVolume, includeEmailPatterns,
    onlyWithPitchForm, verifySmtp, stages, niches,
  } = config;

  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const selectedTypes = (config.investorTypes ?? []).filter(Boolean);
  const strictTypes = selectedTypes.length > 0 && selectedTypes.length < ALL_INVESTOR_TYPES.length;
  const isAngelMode = selectedTypes.some((t) => /angel/i.test(t));
  const isMicroVcMode = selectedTypes.some((t) => /micro\s*vc|micro venture/i.test(t));
  const roleMailbox = (e: string) => /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);
  const personalishMailbox = (e: string) => !roleMailbox(e);
  let browser: Browser | null = null;

  try {
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    });

    const queries = buildWebQueries(config);
    console.log(`[web-investors] session=${sessionId} | queries=${queries.length} | target=${targetVolume}`);

    const discoveredOrigins = new Map<string, { niche: string; city: string; country: string }>();
    const processedOrigins = new Set<string>();
    const queryLimit = pLimit(8);

    const discoverFromQueries = async (qs: Array<{ query: string; niche: string; city: string; country: string }>, maxPages = 6) => {
      await Promise.all(
        qs.map((q) =>
          queryLimit(async () => {
            if (cancelledSessions.has(sessionId)) return;
            if (state.leadsCount >= targetVolume) return;
            if (discoveredOrigins.size >= Math.max(300, targetVolume * 5)) return;
            const found = await searchWebForInvestorSites(browser!, q.query, maxPages);
            for (const origin of found) {
              if (!discoveredOrigins.has(origin) && !processedOrigins.has(origin)) {
                discoveredOrigins.set(origin, { niche: q.niche, city: q.city, country: q.country });
              }
            }
          }),
        ),
      );
    };

    // Phase 1: Scan web across queries to collect VC / Angel / Fund domains
    await discoverFromQueries(queries, 6);

    console.log(`[web-investors] session=${sessionId} | discovered ${discoveredOrigins.size} unique investor websites (wave 1)`);

    // Start processing immediately so leads appear while we keep discovering
    await processOrigins(Array.from(discoveredOrigins.entries()).filter(([o]) => !processedOrigins.has(o)));

    // Wave 2: broader directory/open-web queries when we still need more leads
    if (!cancelledSessions.has(sessionId) && state.leadsCount < targetVolume && discoveredOrigins.size < Math.max(120, targetVolume * 2)) {
      const sectors = config.niches.length > 0 ? config.niches : ["startup", "technology"];
      const types = config.investorTypes && config.investorTypes.length > 0 ? config.investorTypes : ["angel investor", "venture capital"];
      const extra: Array<{ query: string; niche: string; city: string; country: string }> = [];
      for (const type of types) {
        for (const sector of sectors.slice(0, 4)) {
          const t = type.toLowerCase();
          const qs = t.includes("angel")
            ? [
                `site:openvc.app "angel" "${sector}" "investor"`,
                `"angel investor" "${sector}" "email" "portfolio" "contact"`,
                `"angel investor" "${sector}" "write to" OR "contact me" "startup"`,
                `"solo angel investor" "${sector}" "investments" "reach out"`,
                `"seed angel" "${sector}" "personal website" "investor"`,
              ]
            : [
                `site:openvc.app "${type}" "${sector}"`,
                `"${type}" "${sector}" "partner" "email" "portfolio"`,
                `"${type}" "${sector}" "team" "contact" "invest"`,
                `"${type}" "${sector}" "fund" "apply" "founder"`,
              ];
          for (const q of qs) extra.push({ query: q, niche: sector, city: "Global", country: "Global" });
        }
      }
      await discoverFromQueries(extra.slice(0, 80), 5);
      console.log(`[web-investors] session=${sessionId} | discovered ${discoveredOrigins.size} unique investor websites (wave 2)`);
    }

    await browser.close().catch(() => {});
    browser = null;

    // Phase 2+: Deep crawl discovered websites in waves until target met or exhausted
    const siteLimit = pLimit(20);
    const emailLimit = pLimit(80);
    const stageStr = stages.length > 0 ? stages.join(", ") : null;
    const sectorStr = niches.length > 0 ? niches.join(", ") : null;

    const processOrigins = async (entries: Array<[string, { niche: string; city: string; country: string }]>) => {
      await Promise.all(entries.map(([origin, meta]) =>
        siteLimit(async () => {
          if (cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume) return;
          if (processedOrigins.has(origin)) return;
          processedOrigins.add(origin);
          if (await waitIfPaused(sessionId, state)) return;

          const urls = [origin, ...CRAWL_PATHS.map((p) => `${origin}${p}`)];
          const fetched = await Promise.allSettled(
            urls.map(async (u) => ({ url: u, html: await fetchPage(u, 3000) })),
          );

          const pages: Array<{ url: string; html: string | null }> = [];
          let firmName = new URL(origin).hostname.replace(/^www\./, "");
          let description: string | null = null;
          const allMembers: ReturnType<typeof extractTeamMembers> = [];
          const siteEmails = new Set<string>();

          for (const r of fetched) {
            if (r.status !== "fulfilled") continue;
            pages.push(r.value);
            if (!r.value.html) continue;
            const $ = cheerio.load(r.value.html);
            if (r.value.url === origin) {
              firmName = deriveFirmName($, origin);
              // Page titles like "The Best Pitch Deck Examples" are not firms -
              // drop the whole site instead of saving junk leads.
              if (looksLikeJunkPhrase(firmName)) return;
              description =
                $('meta[name="description"]').attr("content")?.trim() ||
                $('meta[property="og:description"]').attr("content")?.trim() ||
                null;
            }
            extractAllEmailsFromHtml(r.value.html).forEach((e) => siteEmails.add(e));
            allMembers.push(...extractTeamMembers($));
          }

          // Detect Pitch Us / Submit Deck / Apply form
          const pitchInfo = await detectPitchFormForSite(origin, pages);
          if (onlyWithPitchForm && !pitchInfo.hasPitchForm) {
            return;
          }

          // Skip non-investor SaaS/corporate sites that lack VC/angel keywords and pitch forms
          const combinedSiteText = pages
            .slice(0, 6)
            .map((p) => (p.html ? cheerio.load(p.html)("title, h1, h2, h3, meta[name='description'], p, a").text().slice(0, 4000) : ""))
            .join(" ");
          const hasInvestorEmail = Array.from(siteEmails).some((e) => /^(pitch|deals|invest|founders|submit|partner|hello|contact|info)@/i.test(e));
          const hasAnyPersonalEmail = Array.from(siteEmails).some((e) => personalishMailbox(e));
          const looksInvestor = INVESTOR_SITE_KEYWORDS.test(combinedSiteText);
          if (!isAngelMode && !pitchInfo.hasPitchForm && allMembers.length === 0 && !hasInvestorEmail && !looksInvestor) {
            return;
          }
          // Angel mode: accept personal/individual sites more easily, but still skip obvious non-investor junk
          if (isAngelMode && !pitchInfo.hasPitchForm && allMembers.length === 0 && !hasAnyPersonalEmail && !hasInvestorEmail && !looksInvestor) {
            return;
          }

          const ruleMeta = extractMetadataFromPages(pages, origin, {
            investorType: config.investorTypes?.[0] || (isAngelMode ? "Angel Investor" : "VC Firm"),
            stages: stageStr,
            sectors: sectorStr,
            candidates: selectedTypes,
          });
          if (isAngelMode && !/angel/i.test(ruleMeta.investorType || "")) {
            // In angel-only mode, keep person-level matches labeled as Angel unless clearly a fund.
            if (!/fund|capital|partners|venture/i.test(firmName)) ruleMeta.investorType = "Angel Investor";
          }

          // Global-founder check: drop investors that clearly only back their
          // own region when the user asked for global-accepting investors only.
          const geoFocus = extractGeoFocusFromText(ruleMeta.summaryText);
          if (config.onlyGlobalFounders && geoFocus === "regional") return;

          // Respect the investor types the user picked (loose match to avoid dropping valid angels/micro VCs).
          if (strictTypes && ruleMeta.classified) {
            const wanted = selectedTypes.map((t) => t.toLowerCase());
            const got = (ruleMeta.investorType || "").toLowerCase();
            const typeMatch = wanted.some((t) => got === t || got.includes(t) || t.includes(got) || (t.includes("angel") && got.includes("angel")) || (t.includes("micro") && got.includes("micro")));
            if (!typeMatch && !(isAngelMode && /angel|individual|operator/i.test(got))) {
              return;
            }
          }

          const uniqueMembers = new Map<string, (typeof allMembers)[number]>();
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

              const leadId = await insertLeadRecord(
                {
                  sessionId,
                  userId,
                  sourceType: "web_investors",
                  niche: meta.niche,
                  city: meta.city,
                  country: meta.country,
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
                  roleTitle: m.roleTitle || "Investor / Partner",
                  firmName,
                  linkedinUrl: m.linkedinUrl || ruleMeta.linkedinUrl,
                  twitterUrl: ruleMeta.twitterUrl,
                  crunchbaseUrl: ruleMeta.crunchbaseUrl,
                  angellistUrl: ruleMeta.angellistUrl,
                  investorType: ruleMeta.investorType,
                  stages: ruleMeta.stages,
                  sectors: ruleMeta.sectors,
                  checkSize: ruleMeta.checkSize,
                  geoFocus,
                  bio: pitchInfo.formKind ? `[${pitchInfo.formKind}] ${description ?? ""}`.trim() : description,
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
                    16_000,
                    null,
                  );
                  if (emailRes) {
                    await updateLeadEmail(
                      leadId,
                      sessionId,
                      state,
                      emailRes.email,
                      emailRes.verified,
                      emailRes.source,
                      emailRes.emailStatus,
                    );
                  } else {
                    // No email for this contact - let the firm's next contact
                    // replace it instead of the firm staying stuck emailless.
                    markLeadEmailFailed(leadId);
                  }
                }).catch(() => {});
              }
            }
          } else {
            const allEmails = Array.from(siteEmails);
            const personalEmail = allEmails.find((e) => personalishMailbox(e)) || null;
            const roleEmail =
              allEmails.find((e) => /^(pitch|deals|invest|founders|submit|partner)@/i.test(e)) ||
              allEmails.find((e) => roleMailbox(e)) ||
              allEmails[0] ||
              null;
            const bestSiteEmail = (isAngelMode ? (personalEmail || null) : (personalEmail || roleEmail));

            // Skip firms with neither a usable email nor a pitch form
            if (!bestSiteEmail && !pitchInfo.hasPitchForm) return;
            // Skip marketing/CTA page titles masquerading as firm names
            if (looksLikeJunkPhrase(firmName)) return;
            // Angel mode: avoid generic role-mailbox-only firm entries; we want personal contacts.
            const nameLooksPerson = /^[A-Z][a-z]+(?:\s+[A-Z][a-z'.-]+){1,3}$/.test((firmName || "").trim());
            if (isAngelMode && !personalEmail && !(pitchInfo.hasPitchForm && nameLooksPerson)) return;

            const derivedNameFromEmail = personalEmail ? personalEmail.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim() : "";
            const leadName = (isAngelMode && !nameLooksPerson && derivedNameFromEmail.split(" ").length >= 2)
              ? derivedNameFromEmail
              : firmName;
            const leadId = await insertLeadRecord(
              {
                sessionId,
                userId,
                sourceType: "web_investors",
                niche: meta.niche,
                city: meta.city,
                country: meta.country,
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
                bio: pitchInfo.formKind ? `[${pitchInfo.formKind}] ${description ?? ""}`.trim() : description,
              },
              sessionId,
              state,
              globalSeen,
            );

            if (leadId && bestSiteEmail) {
              const knownEmail = bestSiteEmail;
              emailLimit(async () => {
                const check = await verifyEmailAddress(knownEmail, { smtpCheck: verifySmtp });
                await updateLeadEmail(leadId, sessionId, state, knownEmail, check.valid, "website_scraped", check.status);
              }).catch(() => {});
            }
          }
        }),
      ));
    };

    await processOrigins(Array.from(discoveredOrigins.entries()));

    // Keep going if target not met: discover more origins and process them.
    for (let wave = 3; wave <= 5 && !cancelledSessions.has(sessionId) && state.leadsCount < targetVolume; wave++) {
      if (browser == null) {
        browser = await chromium.launch({
          headless: true,
          args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
        });
      }
      const sectors = config.niches.length > 0 ? config.niches : ["startup", "technology"];
      const types = config.investorTypes && config.investorTypes.length > 0 ? config.investorTypes : ["angel investor", "venture capital"];
      const extra: Array<{ query: string; niche: string; city: string; country: string }> = [];
      for (const type of types) {
        for (const sector of sectors.slice(0, 4)) {
          const t = type.toLowerCase();
          const qs = t.includes("angel")
            ? [
                `"angel investor" "${sector}" "portfolio" "email" page ${wave}`,
                `"startup angel" "${sector}" "contact" "invested in" ${wave}`,
                `"operator angel investor" "${sector}" "reach me"`,
              ]
            : [
                `"${type}" "${sector}" "portfolio companies" "contact" ${wave}`,
                `"${type}" "${sector}" "investment team" "email"`,
              ];
          for (const q of qs) extra.push({ query: q, niche: sector, city: "Global", country: "Global" });
        }
      }
      const before = discoveredOrigins.size;
      await discoverFromQueries(extra.slice(0, 60), 5);
      await browser.close().catch(() => {});
      browser = null;
      const newEntries = Array.from(discoveredOrigins.entries()).filter(([o]) => !processedOrigins.has(o));
      console.log(`[web-investors] session=${sessionId} | wave ${wave} discovered +${discoveredOrigins.size - before} (new ${newEntries.length}) | leads=${state.leadsCount}/${targetVolume}`);
      if (newEntries.length === 0) break;
      await processOrigins(newEntries);
    }
    const drainStart = Date.now();
    while (emailLimit.pendingCount > 0 || emailLimit.activeCount > 0) {
      if (Date.now() - drainStart > 300_000 || cancelledSessions.has(sessionId)) break;
      await sleep(1_000);
    }

    if (shouldFinalize) await finalizeSession(sessionId, state);
    console.log(`[web-investors] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[web-investors] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) await finalizeSession(sessionId, state, err?.message ?? "Web investor scrape failed");
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
