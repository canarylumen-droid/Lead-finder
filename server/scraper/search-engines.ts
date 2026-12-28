import type { Page } from "playwright-chromium";
import * as cheerio from "cheerio";
import pLimit from "p-limit";

export interface SearchHit {
  title: string;
  href: string;
  snippet: string;
}

interface SearchInstance {
  name: string;
  base: string;
  format: "json" | "ddg-html";
  /** Minimum spacing between request starts on this instance (rate limiting). */
  minGapMs: number;
  /** Epoch ms of the next free slot (reserved atomically). */
  nextAvailableAt: number;
  /** Epoch ms until which the instance is in penalty cooldown. */
  cooldownUntil: number;
  failures: number;
}

// Working public search backends, tuned for polite pacing. searxng.world and
// searxng.online expose JSON; DuckDuckGo's HTML endpoint is a third fallback
// (and gets its quotes stripped because over-quoted queries return 0 there).
// Everything is plain HTTP — no browser launch.
const INSTANCES: SearchInstance[] = [
  { name: "searxng.world",  base: "https://searxng.world",  format: "json",     minGapMs: 2300, nextAvailableAt: 0, cooldownUntil: 0, failures: 0 },
  { name: "searxng.online", base: "https://searxng.online", format: "json",     minGapMs: 2400, nextAvailableAt: 0, cooldownUntil: 0, failures: 0 },
  { name: "duckduckgo",     base: "https://html.duckduckgo.com", format: "ddg-html", minGapMs: 3800, nextAvailableAt: 0, cooldownUntil: 0, failures: 0 },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Shared global cap on concurrent search calls inside this process. The pool
// itself is paced per instance; this just stops a thousand queued promises
// from piling up at once.
const searchLimit = pLimit(Math.max(2, Number(process.env.SEARCH_CONCURRENCY || 24)));

const searchCache = new Map<string, { at: number; hits: SearchHit[] }>();
const SEARCH_CACHE_TTL = 10 * 60_000;
const searchInflight = new Map<string, Promise<SearchHit[]>>();

const SEARCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

function encode(s: string): string {
  return encodeURIComponent(s.replace(/\s+/g, " ").trim());
}

function markFailure(inst: SearchInstance, hard: boolean): void {
  inst.failures = Math.min(6, inst.failures + 1);
  // Short initial penalty so a single rate-limit blip doesn't blacklist a
  // backend for the whole run; doubles on repeated failures up to 3 minutes.
  const baseMs = hard ? 25_000 : 10_000;
  const cool = Math.min(3 * 60_000, baseMs * Math.pow(2, inst.failures - 1));
  inst.cooldownUntil = Date.now() + cool;
}

function markSuccess(inst: SearchInstance): void {
  inst.failures = 0;
}

/**
 * Reserve the next free request slot on an instance. Slots are paced at
 * `minGapMs` between starts so we never trip the backend's burst limiter.
 */
async function reserveSlot(inst: SearchInstance): Promise<boolean> {
  for (;;) {
    const now = Date.now();
    if (now < inst.cooldownUntil) return false;
    const slot = Math.max(now, inst.nextAvailableAt);
    if (slot <= now) {
      inst.nextAvailableAt = now + inst.minGapMs;
      return true;
    }
    await sleep(Math.min(slot - now, 400));
  }
}

function resolveHitUrl(raw: string, base: string): string | null {
  try {
    const h = raw.trim();
    if (!h || h.startsWith("#") || h.startsWith("javascript:") || h.startsWith("mailto:")) return null;
    const u = new URL(h, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // Unwrap common redirect wrappers (DuckDuckGo /l/?uddg=, /redirect?url=).
    if (u.hostname.endsWith("duckduckgo.com") && u.searchParams.get("uddg")) {
      return decodeURIComponent(u.searchParams.get("uddg")!);
    }
    if (u.pathname === "/redirect" || u.pathname === "/url" || u.pathname === "/l/") {
      const target = u.searchParams.get("url") || u.searchParams.get("q") || u.searchParams.get("uddg");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    return u.href;
  } catch {
    return null;
  }
}

function parseJsonResponse(data: any): { hits: SearchHit[]; hasMore: boolean } {
  const rows: any[] = Array.isArray(data?.results) ? data.results : [];
  const hits: SearchHit[] = [];
  for (const r of rows) {
    const href = resolveHitUrl(String(r?.url ?? ""), "https://searxng.world");
    if (!href) continue;
    const title = String(r?.title ?? "").replace(/\s+/g, " ").trim();
    const snippet = String(r?.content ?? r?.snippet ?? "").replace(/\s+/g, " ").trim();
    if (!title && !snippet) continue;
    hits.push({ title: title || snippet.slice(0, 80), href, snippet });
  }
  const hasMore = rows.length >= 15;
  return { hits, hasMore };
}

function parseDdgHtml(html: string, base: string): { hits: SearchHit[]; hasMore: boolean; blocked: boolean } {
  const $ = cheerio.load(html);
  const lower = html.toLowerCase();
  const blocked =
    lower.includes("anomaly-modal") ||
    lower.includes("verify you are human") ||
    lower.includes("unusual traffic") ||
    lower.includes("captcha");
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  $("div.result, div.web-result").each((_, el) => {
    const $el = $(el);
    const a = $el.find("a.result__a").first();
    const rawHref = a.attr("href") || $el.find("a[href]").first().attr("href") || "";
    const href = resolveHitUrl(rawHref, base);
    if (!href || seen.has(href)) return;
    const title = (a.text() || "").replace(/\s+/g, " ").trim();
    const snippet = (
      $el.find(".result__snippet").first().text() ||
      $el.find(".result__body").first().text() ||
      ""
    ).replace(/\s+/g, " ").trim();
    if (!title && !snippet) return;
    seen.add(href);
    hits.push({ title: title || snippet.slice(0, 80), href, snippet });
  });
  return {
    hits,
    hasMore: $("input[name='s']").length > 0 && hits.length >= 8,
    blocked: blocked && hits.length === 0,
  };
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: SEARCH_HEADERS,
      redirect: "follow",
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryInstance(
  inst: SearchInstance,
  query: string,
  pageNum: number,
): Promise<{ hits: SearchHit[]; hasMore: boolean; failed: boolean; hard: boolean }> {
  let url: string;
  if (inst.format === "json") {
    const pageno = pageNum > 1 ? `&pageno=${pageNum}` : "";
    url = `${inst.base}/search?q=${encode(query)}&format=json&language=en-US${pageno}`;
  } else {
    // DuckDuckGo returns zero results for heavily quoted queries.
    const simplified = query.replace(/"/g, " ").replace(/\s+/g, " ").trim();
    const offset = pageNum > 1 ? `&s=${(pageNum - 1) * 10}` : "";
    url = `${inst.base}/html/?q=${encode(simplified)}${offset}`;
  }

  const timeout = inst.format === "json" ? 9_000 : 11_000;
  const res = await fetchWithTimeout(url, timeout);
  if (!res) return { hits: [], hasMore: false, failed: true, hard: false };
  if (res.status === 429 || res.status === 403 || res.status === 503 || res.status >= 500) {
    return { hits: [], hasMore: false, failed: true, hard: true };
  }
  if (res.status === 202) {
    // DuckDuckGo anomaly/challenge page.
    return { hits: [], hasMore: false, failed: true, hard: true };
  }
  if (!res.ok) return { hits: [], hasMore: false, failed: true, hard: false };

  const ct = res.headers.get("content-type") || "";
  try {
    const text = await res.text();
    if (inst.format === "json") {
      try {
        const data = JSON.parse(text);
        const parsed = parseJsonResponse(data);
        return { hits: parsed.hits, hasMore: parsed.hasMore, failed: false, hard: false };
      } catch {
        // An instance may serve an HTML challenge while JSON was requested.
        if (/captcha|verify you are human|unusual traffic|challenge/i.test(text)) {
          return { hits: [], hasMore: false, failed: true, hard: true };
        }
        return { hits: [], hasMore: false, failed: true, hard: false };
      }
    }
    if (!ct.includes("text/html") && !ct.includes("text/plain")) {
      return { hits: [], hasMore: false, failed: true, hard: false };
    }
    const parsed = parseDdgHtml(text, inst.base);
    if (parsed.blocked) return { hits: [], hasMore: false, failed: true, hard: true };
    return { hits: parsed.hits, hasMore: parsed.hasMore, failed: false, hard: false };
  } catch {
    return { hits: [], hasMore: false, failed: true, hard: false };
  }
}

/** Choose the healthiest instance whose next slot is available soonest. */
function orderedInstances(): SearchInstance[] {
  const now = Date.now();
  const ready = (inst: SearchInstance) => Math.max(inst.nextAvailableAt, inst.cooldownUntil, now);
  return [...INSTANCES].sort((a, b) => {
    const aCooling = a.cooldownUntil > now ? 1 : 0;
    const bCooling = b.cooldownUntil > now ? 1 : 0;
    if (aCooling !== bCooling) return aCooling - bCooling;
    if (aCooling) return a.cooldownUntil - b.cooldownUntil;
    return ready(a) - ready(b);
  });
}

async function fetchPageHits(query: string, pageNum: number): Promise<{ hits: SearchHit[]; hasMore: boolean }> {
  const order = orderedInstances();
  let tried = 0;
  for (const inst of order) {
    if (tried >= INSTANCES.length) break;
    if (inst.cooldownUntil > Date.now()) continue;
    const reserved = await reserveSlot(inst);
    if (!reserved) continue;
    tried++;
    const res = await queryInstance(inst, query, pageNum);
    if (!res.failed) {
      markSuccess(inst);
      return { hits: res.hits, hasMore: res.hasMore };
    }
    markFailure(inst, res.hard);
  }
  // Everything was cooling or failed: wait for the soonest cooldown and retry
  // the healthiest instance once. Without this, a short rate-limit cooldown
  // makes whole waves return zero hits and look like "search exhausted".
  const now = Date.now();
  const soonest = Math.min(...INSTANCES.map((i) => Math.max(i.cooldownUntil, now)));
  const wait = Math.max(300, Math.min(26_000, soonest - now + 300));
  await sleep(wait);
  const inst = [...INSTANCES].sort(
    (a, b) => Math.max(a.cooldownUntil, a.nextAvailableAt) - Math.max(b.cooldownUntil, b.nextAvailableAt),
  )[0];
  if (inst.cooldownUntil <= Date.now() && (await reserveSlot(inst))) {
    const res = await queryInstance(inst, query, pageNum);
    if (!res.failed) {
      markSuccess(inst);
      return { hits: res.hits, hasMore: res.hasMore };
    }
    markFailure(inst, res.hard);
  }
  return { hits: [], hasMore: false };
}

function siteTargets(query: string): string[] {
  const out: string[] = [];
  const re = /site:([^\s)]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query))) out.push(m[1].replace(/^https?:\/\//i, "").replace(/^www\./i, "").toLowerCase());
  return out;
}

/** Reject hits that violate an explicit `site:` constraint (blocks are common
 *  when a search backend returns unrelated results for a constrained query). */
function passesQuerySanity(query: string, hit: SearchHit): boolean {
  const targets = siteTargets(query);
  if (targets.length === 0) return true;
  try {
    const u = new URL(hit.href);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = (u.pathname + u.search).toLowerCase();
    return targets.some((t) => {
      const slash = t.indexOf("/");
      const tHost = (slash === -1 ? t : t.slice(0, slash)).replace(/^www\./, "");
      const tPath = slash === -1 ? "" : t.slice(slash);
      const hostOk = host === tHost || host.endsWith(`.${tHost}`);
      return hostOk && (!tPath || path.startsWith(tPath));
    });
  } catch {
    return false;
  }
}

function sanitizeQueryForCache(query: string): string {
  return query.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Public API — drop-in compatible with the old browser-based implementation.
 * The `page` argument is accepted for backwards compatibility and ignored.
 *
 * Uses paced HTTP search backends (SearXNG JSON + DuckDuckGo HTML) with
 * per-instance rate limiting, penalty cooldowns, paging and a short-lived
 * cache. Identical in-flight queries are coalesced.
 */
export async function collectSearchHits(
  _page: Page | null,
  query: string,
  maxPages = 2,
  filter?: (href: string) => boolean,
  shouldStop?: () => boolean,
): Promise<SearchHit[]> {
  const cleanQuery = (query || "").replace(/\s+/g, " ").trim();
  if (!cleanQuery || shouldStop?.()) return [];
  const pageCap = Math.max(1, Math.min(4, maxPages || 1));
  const cacheKey = `${sanitizeQueryForCache(cleanQuery)}|${pageCap}`;
  const cached = searchCache.get(cacheKey);
  let raw: SearchHit[] | null = cached && Date.now() - cached.at < SEARCH_CACHE_TTL ? cached.hits : null;

  if (!raw) {
    const existing = searchInflight.get(cacheKey);
    if (existing) {
      raw = await existing;
    } else {
      const job = (async () => {
        const collected: SearchHit[] = [];
        const seen = new Set<string>();
        for (let pageNum = 1; pageNum <= pageCap; pageNum++) {
          if (shouldStop?.()) break;
          const res = await searchLimit(() => fetchPageHits(cleanQuery, pageNum));
          let accepted = 0;
          for (const h of res.hits) {
            const key = h.href.split("#")[0];
            if (seen.has(key)) continue;
            if (!passesQuerySanity(cleanQuery, h)) continue;
            seen.add(key);
            collected.push({ ...h, href: key });
            accepted++;
          }
          // Stop paging when the backend returned nothing new / has no more pages.
          if (!res.hasMore || accepted === 0) break;
        }
        if (collected.length > 0) {
          if (searchCache.size > 1500) searchCache.clear();
          searchCache.set(cacheKey, { at: Date.now(), hits: collected });
        }
        return collected;
      })();
      searchInflight.set(cacheKey, job);
      try {
        raw = await job;
      } finally {
        searchInflight.delete(cacheKey);
      }
    }
  }

  if (!raw || !raw.length) return [];
  return filter ? raw.filter((h) => filter(h.href)) : raw;
}

/** Warm the pool at server start so the first query isn't paying TCP/TLS setup. */
export async function warmSearchPool(): Promise<void> {
  const res = await fetchPageHits("venture capital healthcare", 1).catch(() => ({ hits: [], hasMore: false }));
  if (res.hits.length > 0) {
    searchCache.set("venture capital healthcare|1", { at: Date.now(), hits: res.hits });
  }
}

/** Diagnostics snapshot (used by health checks / debugging). */
export function searchPoolStatus(): Array<{ name: string; failures: number; coolingForMs: number; nextSlotInMs: number }> {
  const now = Date.now();
  return INSTANCES.map((i) => ({
    name: i.name,
    failures: i.failures,
    coolingForMs: Math.max(0, i.cooldownUntil - now),
    nextSlotInMs: Math.max(0, i.nextAvailableAt - now),
  }));
}
