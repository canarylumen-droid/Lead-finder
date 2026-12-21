import { chromium, type Browser } from "playwright-chromium";
import pLimit from "p-limit";
import os from "os";
import { db } from "../db.js";
import { leads, scrapeSessions, type InsertLead } from "../../shared/schema.js";
import { eq } from "drizzle-orm";
import { scraperEvents } from "../events.js";
import { hasMXRecord } from "./email-finder.js";
import { enrichBusinessContact } from "./contact-enricher.js";
import {
  cancelledSessions,
  pausedSessions,
  loadGlobalSeen,
  buildLeadDedupeKeys,
} from "./shared-session.js";

// ─── Global session control sets (shared across all scrapers) ────────────────
export { cancelledSessions, pausedSessions };

export interface ScrapeConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  maxReviews: number;
  targetVolume: number;
  includePhone: boolean;
  /** Shared across sources when running an "All Sources" session. */
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  /** false = don't mark the session finished (another source still runs). */
  finalize?: boolean;
}

// ─── Skip top results (high-review businesses from page 1) ───────────────────
const SKIP_TOP_RESULTS = 20;
const EMIT_EVERY       = 1;  // emit WebSocket update on every new lead

// ─── Concurrency config ───────────────────────────────────────────────────────
// Email workers are plain HTTP fetches — extremely lightweight, scale aggressively.
// Map workers are Playwright browser contexts sharing one browser process (~20-30MB each).
// Override via env: SCRAPER_CONCURRENCY=N  EMAIL_CONCURRENCY=N
function detectConcurrency(): { maps: number; email: number } {
  const gbTotal = os.totalmem() / 1024 ** 3;
  let maps: number;
  let email: number;

  if      (gbTotal >= 60) { maps = 800;  email = 15_000; }  // 64 GB
  else if (gbTotal >= 28) { maps = 500;  email =  7_500; }  // 32 GB
  else if (gbTotal >= 14) { maps =  20;  email =    600; }  // 16 GB
  else if (gbTotal >=  7) { maps =   8;  email =    200; }  //  8 GB (local PC tuned)
  else if (gbTotal >=  3) { maps =   3;  email =     80; }  //  4 GB
  else                    { maps =   1;  email =     30; }  // tiny / CI

  if (process.env.SCRAPER_CONCURRENCY) maps  = parseInt(process.env.SCRAPER_CONCURRENCY, 10);
  if (process.env.EMAIL_CONCURRENCY)   email = parseInt(process.env.EMAIL_CONCURRENCY,   10);

  console.log(`[scraper] RAM: ${gbTotal.toFixed(1)} GB → Maps: ${maps}, Email: ${email}`);
  return { maps, email };
}

const MAX_LEADS_PER_QUERY = 180;
const { maps: MAPS_CONCURRENCY, email: EMAIL_CONCURRENCY } = detectConcurrency();

interface SessionState {
  leadsCount: number;
  emailCount: number;
  startTime:  number;
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

function emitUpdate(sessionId: number, state: SessionState, status: "running" | "completed" | "failed" | "paused") {
  const elapsed = (Date.now() - state.startTime) / 60_000;
  const lpm     = elapsed > 0.05 ? Math.round(state.leadsCount / elapsed) : 0;
  scraperEvents.emit("session_update", {
    sessionId,
    leadsCount:     state.leadsCount,
    emailCount:     state.emailCount,
    status,
    leadsPerMinute: lpm,
  });
}

async function saveLead(
  data: InsertLead,
  sessionId: number,
  state: SessionState,
  emailLimit: ReturnType<typeof pLimit>,
  website: string | null,
  globalSeen: Set<string>,
) {
  // Phone-only businesses are still useful now that the goal is personal
  // contact data — don't require a website just to enumerate an email.
  if (!website && !data.phone) return;

  // Cross-session dedup: skip if this user already has this business+city
  // (keys are normalised so "Joe's Plumbing" / "Joes Plumbing LLC" match).
  const dedupeKeys = buildLeadDedupeKeys(data);
  if (dedupeKeys.some((k) => globalSeen.has(k))) return;

  // Reserve before inserting so parallel workers can't double-insert the same
  // business while both are in flight.
  for (const k of dedupeKeys) globalSeen.add(k);

  let insertedId: number | null = null;
  try {
    const rows = await (db.insert(leads) as any)
      .values(data)
      .onConflictDoNothing()
      .returning({ id: leads.id });
    insertedId = rows[0]?.id ?? null;
  } catch {
    for (const k of dedupeKeys) globalSeen.delete(k);
    return;
  }

  if (!insertedId) return; // DB conflict — keys stay reserved

  state.leadsCount++;

  if (state.leadsCount % EMIT_EVERY === 0 || state.leadsCount === 1) {
    await db
      .update(scrapeSessions)
      .set({ leadsCount: state.leadsCount, emailCount: state.emailCount })
      .where(eq(scrapeSessions.id, sessionId))
      .catch(() => {});
    emitUpdate(sessionId, state, "running");
  }

  // People-first website enrichment — never blocks map scraping.
  // Extracts the owner/founder's real name + role, a direct phone, founding
  // year/years in business, and the most personal email the site exposes.
  if (website) {
    const lid = insertedId;
    emailLimit(async () => {
      const enrichment = await withTimeout(
        enrichBusinessContact(website, {
          businessName: data.name,
          businessPhone: data.phone ?? null,
          allowEmailGuess: true,
        }),
        40_000,
        undefined,
      );

      // Timed out — leave contact_enriched_at NULL so a later backfill retries.
      if (enrichment === undefined) return;

      const updates: Record<string, unknown> = { contactEnrichedAt: new Date() };
      if (enrichment) {
        if (enrichment.contactName)   updates.contactName   = enrichment.contactName;
        if (enrichment.contactRole)   updates.contactRole   = enrichment.contactRole;
        if (enrichment.contactPhone)  updates.contactPhone  = enrichment.contactPhone;
        if (enrichment.businessStarted) updates.businessStarted = enrichment.businessStarted;
        if (enrichment.yearsInBusiness !== null) updates.yearsInBusiness = enrichment.yearsInBusiness;
        // info@/support@ found on the site → stored as-is (corporate inboxes
        // are kept when the site publishes no personal one; the rank-based
        // upgrade in routes.ts later swaps in a name mailbox if one appears).
        if (enrichment.email) {
          const mx = await withTimeout(hasMXRecord(enrichment.email), 4_000, false);
          updates.email         = enrichment.email;
          updates.emailVerified = mx ? 1 : 0;
          updates.emailStatus   = mx ? "mx_verified" : "unverified";
          updates.emailSource   = enrichment.emailSource;
          updates.emailType     = enrichment.emailType;
        }
      }

      await (db.update(leads) as any)
        .set(updates)
        .where(eq(leads.id, lid))
        .catch(() => {});

      if (enrichment?.email) {
        state.emailCount++;
        await db
          .update(scrapeSessions)
          .set({ emailCount: state.emailCount })
          .where(eq(scrapeSessions.id, sessionId))
          .catch(() => {});
        emitUpdate(sessionId, state, "running");
      }
    }).catch(() => {});
  }
}

async function scrapeQuery(opts: {
  browser: Browser;
  niche: string;
  city: string;
  country: string;
  maxReviews: number;
  targetPerQuery: number;
  sessionId: number;
  userId: number;
  includePhone: boolean;
  state: SessionState;
  emailLimit: ReturnType<typeof pLimit>;
  stopped: { value: boolean };
  globalSeen: Set<string>;
}): Promise<void> {
  const {
    browser, niche, city, country, maxReviews, targetPerQuery,
    sessionId, userId, includePhone, state, emailLimit, stopped, globalSeen,
  } = opts;

  // Abort/pause check before starting
  if (cancelledSessions.has(sessionId)) { stopped.value = true; return; }

  const realTarget = Math.min(targetPerQuery, MAX_LEADS_PER_QUERY);
  const query      = `${niche} in ${city}`;
  const url        = `https://www.google.com/maps/search/${encodeURIComponent(query)}`;

  // Light stagger: 0–1.5s at high concurrency to avoid thundering-herd on Google
  const staggerMs = MAPS_CONCURRENCY > 50 ? Math.floor(Math.random() * 1500) : Math.floor(Math.random() * 4000);
  await sleep(staggerMs);

  let context;
  try {
    context = await browser.newContext({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport:  { width: 1280, height: 900 },
      locale:    "en-US",
    });
    // Google serves a consent interstitial ("Before you continue to Google Maps")
    // to this IP/region. Pre-set consent cookies so Maps loads directly.
    await context.addCookies([
      { name: "SOCS",    value: "CAISEKgDEhIaAB", domain: ".google.com", path: "/" },
      { name: "CONSENT", value: "PENDING+999",    domain: ".google.com", path: "/" },
    ]);
  } catch (ctxErr: any) {
    console.log(`[scraper] context error (browser down?): ${ctxErr?.message?.slice(0, 80)}`);
    return;
  }

  try {
    const page = await context.newPage();
    await page.route("**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,ttf,eot,mp4,mp3,ico}", (r) => r.abort());
    const gotoResult = await withTimeout(page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 }), 30_000, null);
    if (!gotoResult) { console.log(`[scraper] goto timeout: ${query}`); return; }

    // Fallback: if the consent page still appears, click "Accept all". There are
    // TWO matching buttons — without .first() Playwright's strict mode throws,
    // the error was swallowed, and every query silently returned 0 leads.
    try {
      const onConsent =
        page.url().includes("consent.google.com") ||
        (await page.title().catch(() => "")).includes("Before you continue");
      if (onConsent) {
        const btn = page
          .locator('button[aria-label="Accept all"], button:has-text("Accept all")')
          .first();
        if (await btn.isVisible({ timeout: 3_000 }).catch(() => false)) {
          await btn.click({ timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(1_000);
        }
      }
    } catch (_) {}

    let feedLoaded = true;
    try {
      await page.locator('div[role="feed"]').waitFor({ timeout: 12_000 });
    } catch (_) { feedLoaded = false; }

    if (!feedLoaded) {
      const title = await page.title().catch(() => "?");
      console.log(`[scraper] no feed (title="${title}"): ${query}`);
      return;
    }

    const seenNames    = new Set<string>();
    let localCollected = 0;
    let noChangeStreak = 0;
    let prevCardCount  = 0;
    let sameCountReps  = 0;

    while (localCollected < realTarget && !stopped.value) {
      // Check for abort / pause every iteration
      if (cancelledSessions.has(sessionId)) { stopped.value = true; break; }
      while (pausedSessions.has(sessionId) && !cancelledSessions.has(sessionId)) {
        emitUpdate(sessionId, state, "paused");
        await sleep(2_000);
      }
      if (cancelledSessions.has(sessionId)) { stopped.value = true; break; }

      const cards = await withTimeout(
        page.evaluate(() => {
          const items: Array<{
            name: string; url: string; rating: string | null;
            reviews: string | null; phone: string | null;
            address: string | null; website: string | null;
            closed: boolean;
          }> = [];
          document.querySelectorAll("div.Nv2PK").forEach((card) => {
            const name    = card.querySelector("div.qBF1Pd")?.textContent?.trim() ?? "";
            const url     = (card.querySelector("a.hfpxzc") as HTMLAnchorElement)?.href ?? "";
            const rating  = card.querySelector("span.MW4etd")?.textContent?.trim() ?? null;
            const reviews = card.querySelector("span.UY7F9")?.textContent?.replace(/[()]/g, "").trim() ?? null;
            const texts   = Array.from(card.querySelectorAll("div.W4Evc span, span")).map((s) => s.textContent?.trim() ?? "");
            // Phone: try US and international patterns
            const phone   = texts.find((t) =>
              /\(?\d{3}\)?[\s.\-]\d{3}[\s.\-]\d{4}/.test(t) ||
              /\+\d[\d\s\-().]{7,15}/.test(t)
            ) ?? null;
            const address = texts.find((t) => t.includes(",") && !t.match(/^\(?[\d+]/)) ?? null;
            const website = (card.querySelector('a[aria-label*="website"]') as HTMLAnchorElement)?.href ?? null;
            const cardText = card.textContent?.toLowerCase() ?? "";
            const closed = cardText.includes("permanently closed") ||
                           cardText.includes("temporarily closed") ||
                           cardText.includes("closed permanently");
            if (name) items.push({ name, url, rating, reviews, phone, address, website, closed });
          });
          return items;
        }),
        8_000,
        [] as any[],
      );

      if (cards.length === prevCardCount) {
        sameCountReps++;
        if (sameCountReps >= 3) {
          await withTimeout(
            page.evaluate(() => { const f = document.querySelector('div[role="feed"]'); if (f) f.scrollTop += 3000; }),
            3_000, null,
          );
          await page.waitForTimeout(800);
        }
        if (++noChangeStreak >= 8) break;
      } else {
        noChangeStreak = 0;
        sameCountReps  = 0;
        prevCardCount  = cards.length;
      }

      for (let i = SKIP_TOP_RESULTS; i < cards.length; i++) {
        if (stopped.value || localCollected >= realTarget) break;
        const card = cards[i];
        if (!card.name || seenNames.has(card.name)) continue;
        if (card.closed) continue; // skip permanently/temporarily closed

        const reviewsNum = card.reviews ? parseInt(card.reviews.replace(/,/g, ""), 10) : null;
        if (maxReviews > 0 && reviewsNum !== null && reviewsNum > maxReviews) continue;

        seenNames.add(card.name);

        await saveLead(
          {
            sessionId, userId, niche, city, country,
            name:         card.name,
            phone:        includePhone ? (card.phone ?? null) : null,
            website:      card.website ?? null,
            rating:       card.rating ?? null,
            reviewsCount: reviewsNum ?? null,
            address:      card.address ?? null,
            email:        null,
            mapsUrl:      card.url || null,
          },
          sessionId, state, emailLimit, card.website ?? null, globalSeen,
        );
        localCollected++;
      }

      await withTimeout(
        page.evaluate(() => { const f = document.querySelector('div[role="feed"]'); if (f) f.scrollTop += 1200; }),
        3_000, null,
      );
      await page.waitForTimeout(300);
    }
  } finally {
    await context.close().catch(() => {});
  }
}

export async function runScrapeSession(config: ScrapeConfig): Promise<void> {
  const { sessionId, userId, niches, cities, cityCountryMap, maxReviews, targetVolume, includePhone } = config;

  const state: SessionState = config.sharedState ?? { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const stopped = { value: false };
  const shouldFinalize = config.finalize !== false;

  let browser: Browser | null = null;

  // ── Cross-session dedup: normalised keys for every lead this user already has ─
  const globalSeen = config.sharedGlobalSeen ?? (await loadGlobalSeen(userId));
  console.log(`[scraper] session=${sessionId} | globalSeen=${globalSeen.size} dedupe keys for user ${userId}`);

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox", "--disable-setuid-sandbox",
        "--disable-dev-shm-usage", "--disable-gpu",
        "--no-first-run", "--no-zygote",
        "--disable-background-networking", "--disable-default-apps",
        "--disable-extensions", "--mute-audio",
        // High-concurrency memory optimisations
        "--memory-pressure-off",
        "--max_old_space_size=4096",
        "--js-flags=--max-old-space-size=4096",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
      ],
    });

    const queries: Array<{ niche: string; city: string; country: string }> = [];
    for (const niche of niches) {
      for (const city of cities) {
        queries.push({ niche, city, country: cityCountryMap[city] ?? "Unknown" });
      }
    }

    const perQuery = Math.min(
      MAX_LEADS_PER_QUERY,
      Math.ceil(targetVolume / queries.length) + 20,
    );

    console.log(
      `[scraper] session=${sessionId} | ${queries.length} queries | ` +
      `target=${targetVolume} | perQuery=${perQuery} | ` +
      `maps=${MAPS_CONCURRENCY} | email=${EMAIL_CONCURRENCY}`,
    );

    const mapLimit   = pLimit(MAPS_CONCURRENCY);
    const emailLimit = pLimit(EMAIL_CONCURRENCY);

    await Promise.all(
      queries.map((q) =>
        mapLimit(async () => {
          if (stopped.value || cancelledSessions.has(sessionId)) return;
          if (state.emailCount >= targetVolume) { stopped.value = true; return; }

          // Wait while paused
          while (pausedSessions.has(sessionId) && !cancelledSessions.has(sessionId)) {
            await sleep(2_000);
          }
          if (cancelledSessions.has(sessionId)) { stopped.value = true; return; }

          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await withTimeout(
                scrapeQuery({
                  browser: browser!, niche: q.niche, city: q.city, country: q.country,
                  maxReviews, targetPerQuery: perQuery, sessionId, userId,
                  includePhone, state, emailLimit, stopped, globalSeen,
                }),
                90_000,
                undefined,
              );
              break;
            } catch {
              if (attempt === 2) break;
              await sleep(1_500 * (attempt + 1));
            }
          }
        }),
      ),
    );

    // Drain email queue
    const drainStart = Date.now();
    while (emailLimit.pendingCount > 0 || emailLimit.activeCount > 0) {
      if (Date.now() - drainStart > 600_000) break;
      await sleep(1_000);
      emitUpdate(sessionId, state, "running");
    }

    const finalStatus = cancelledSessions.has(sessionId) ? "failed" : "completed";
    const finalError  = cancelledSessions.has(sessionId) ? "Aborted by user" : undefined;

    if (shouldFinalize) {
      await db
        .update(scrapeSessions)
        .set({
          status: finalStatus,
          leadsCount: state.leadsCount,
          emailCount: state.emailCount,
          errorMessage: finalError ?? null,
          completedAt: new Date(),
        })
        .where(eq(scrapeSessions.id, sessionId));

      cancelledSessions.delete(sessionId);
      pausedSessions.delete(sessionId);
    }

    emitUpdate(sessionId, state, finalStatus === "completed" ? "completed" : "failed");
    console.log(`[scraper] session=${sessionId} ${finalStatus} | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[scraper] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) {
      await db
        .update(scrapeSessions)
        .set({
          status: "failed",
          leadsCount: state.leadsCount,
          emailCount: state.emailCount,
          errorMessage: err?.message ?? "Unknown error",
          completedAt: new Date(),
        })
        .where(eq(scrapeSessions.id, sessionId))
        .catch(() => {});
      cancelledSessions.delete(sessionId);
      pausedSessions.delete(sessionId);
    }
    emitUpdate(sessionId, state, "failed");
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
