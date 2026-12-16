import * as cheerio from "cheerio";
import { promises as dns } from "dns";
import net from "net";
import { extractPersonCandidatesFromHtml, isLikelyFirstName, isLikelyPersonName } from "./person-extractor.js";

// ─── Department emails that always reply — never filter these ─────────────────
// Even if the domain is generic (gmail/outlook), these local parts are legit contacts.
const ALWAYS_ALLOW_LOCAL = new Set([
  "sales", "marketing", "admin", "team", "contact",
  "hello", "hi", "info", "enquiries", "enquiry",
  "business", "office", "reception", "booking", "bookings",
  "orders", "billing", "accounts", "invoice", "quotes", "quote",
  "manager", "management", "director", "ceo", "owner",
  "hr", "hiring", "careers", "jobs",
  "help", "support", "customer", "service", "services",
  "ops", "operations", "partnership", "partners", "collab",
]);

// ─── Patterns to always skip (auto-generated / no-reply addresses) ────────────
const SKIP_PATTERNS = [
  "noreply", "no-reply", "donotreply", "do-not-reply", "do_not_reply",
  "bounce", "bounces", "mailer-daemon", "postmaster",
  "unsubscribe", "spam", "abuse", "listserv",
  "notifications", "notification", "alerts", "alert",
  "automated", "auto-reply", "autoreply",
  "system", "robot", "bot@",
];

// ─── Domains known to never have real business emails in their pages ──────────
// Note: gmail.com / outlook.com / hotmail.com are intentionally NOT blocked —
// many small businesses use them and they are valid contacts.
const SKIP_DOMAINS = [
  "sentry.io","sentry-cdn.com","google.com","googleapis.com",
  "facebook.com","twitter.com","instagram.com","linkedin.com",
  "cloudflare.com","amazonaws.com","w3.org","schema.org",
  "example.com","yourdomain.com","domain.com","email.com","test.com",
  "prnewswire.com","businesswire.com","globenewswire.com",
  "wixpress.com","squarespace.com","mailchimp.com","constantcontact.com",
  "wordpress.com","godaddy.com","namecheap.com","sendgrid.net",
  "mailgun.org","zendesk.com","intercom.io","hubspot.com",
  "temp-mail.org","mailinator.com","guerrillamail.com","yopmail.com",
  "10minutemail.com","throwam.com","sharklasers.com","guerrillamailblock.com",
];

const PLACEHOLDER_EMAILS = new Set([
  "test@test.com", "user@domain.com", "name@company.com", "name@domain.com",
  "you@example.com", "your@email.com", "email@domain.com", "info@yourdomain.com",
  "contact@yourdomain.com", "johndoe@example.com", "jane@doe.com",
]);

// Small businesses often publish a free-mail address as their real contact.
// Accept these on the business's own site, but never accept a random third-party
// domain (directories, trade portals, template vendors) as the lead's email.
const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk",
  "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com",
  "gmx.com", "gmx.net", "gmx.de", "mail.com", "zoho.com", "yandex.com",
]);

export function isFreeMailDomain(domain: string | null | undefined): boolean {
  return FREE_MAIL_DOMAINS.has((domain ?? "").toLowerCase());
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

const FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  "Cache-Control": "no-cache",
};

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  const emailRegex = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;
  if (!emailRegex.test(email)) return false;
  const lower = email.toLowerCase();
  if (PLACEHOLDER_EMAILS.has(lower)) return false;
  const [local, domain] = lower.split("@");
  if (!local || !domain) return false;

  // ── Skip noise domains first — no exceptions ─────────────────────────────────
  if (SKIP_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false;
  if (/^(test|example|placeholder)\./.test(domain) || local === "test") return false;

  // ── Always allow known department local parts (sales@, contact@, hello@, etc.) ──
  // Domain check already passed above, so sales@gmail.com is fine; sales@google.com is not.
  if (ALWAYS_ALLOW_LOCAL.has(local)) return true;

  // ── Skip auto-reply / no-reply patterns ──────────────────────────────────────
  if (SKIP_PATTERNS.some((p) => lower.startsWith(p) || local === p.replace(/@$/, ""))) return false;

  // Skip file extensions in local part (image/asset URLs)
  if (local.match(/\.(png|jpg|jpeg|gif|svg|css|js|woff|ttf|eot|ico|webp|pdf|zip)$/)) return false;

  // Reject asset/URL fragments that mimic emails (gallery76626_1920x1080@2x.png)
  if (/\d{4,}/.test(local)) return false;
  const sld = domain.split(".")[0] ?? "";
  if (sld.length < 2 || /^\d/.test(sld)) return false;

  if (local.length < 2 || local.length > 64) return false;

  // Must have valid TLD (2-6 chars, letters only)
  const tld = domain.split(".").pop() ?? "";
  if (!/^[a-z]{2,6}$/.test(tld)) return false;

  return true;
}

// ─── Email scoring — prefer PERSONAL addresses over department ones ──────────
// Outreach to a named human converts far better than a shared info@ inbox.
const DEPT_LOCAL = new Set([
  "info", "contact", "office", "sales", "hello", "hi", "enquiries", "enquiry",
  "admin", "reception", "team", "help", "support", "customer", "service",
  "services", "billing", "accounts", "invoice", "orders", "quotes", "quote",
  "marketing", "business", "booking", "bookings", "ops", "operations",
  "inbound", "claims", "appointments", "dispatch", "emergency", "parts",
  "feedback", "webmaster", "postmaster", "abuse", "hr", "careers", "jobs",
  "hiring", "partnership", "partners", "collab", "customers",
  "frontdesk", "front", "desk", "general", "corporate", "main", "mail",
  "inquiries", "inquiry", "newsletter", "mailing", "press", "post",
]);
const ROLE_LOCAL = new Set([
  "director", "ceo", "owner", "manager", "management", "president",
  "founder", "principal", "partner", "proprietor", "head",
]);

export function scoreEmail(email: string): number {
  const local = email.split("@")[0].toLowerCase();
  // Department inboxes (incl. compound sales.team@) sit at the bottom.
  if (isGenericEmail(email)) return 50;
  if (/^[a-z0-9_]+([.][a-z0-9_]+)+$/.test(local)) return 100; // first.last@ — a named human
  if (ROLE_LOCAL.has(local)) return 90;                        // owner@/director@… addressed to a role
  if (/^[a-z][a-z0-9_]{1,63}$/.test(local)) return 95;         // james@ — a first-name mailbox beats any role box
  return 10;
}

export type EmailType = "personal" | "role" | "department" | "generic";

/**
 * Classify how personal an address is.
 *  - personal  — a real person's name: james.smith@, john.paul.smith@, or a
 *                plain first-name mailbox (james@); also any mailbox that
 *                matches a name printed on the site.
 *  - role      — owner@/manager@/director@… (a job title, not a person)
 *  - department— info@/support@/sales.team@… (a shared company inbox)
 *  - generic   — anything else
 */
export function classifyEmailType(
  email: string,
  person?: { first?: string | null; last?: string | null } | null,
): EmailType {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const compact = local.replace(/[^a-z0-9]/g, "");
  const first = cleanToken(person?.first);
  const last = cleanToken(person?.last);

  if (first) {
    if (last) {
      const patterns = [
        `${first}${last}`,
        `${first}${last[0]}`,
        `${first[0]}${last}`,
        `${last[0]}${first}`,
        first,
      ];
      if (patterns.includes(compact)) return "personal";
    } else if (compact === first) {
      return "personal";
    }
  }

  if (ROLE_LOCAL.has(local) || ROLE_LOCAL.has(compact)) return "role";
  if (DEPT_LOCAL.has(local) || DEPT_LOCAL.has(compact)) return "department";
  // Compound locals: sales.team@ / info.desk@ are department mailboxes even
  // though they look like first.last — check every part before accepting.
  const parts = local.split(/[._-]/);
  if (parts.length > 1) {
    if (parts.some((p) => ROLE_LOCAL.has(p))) return "role";
    if (parts.some((p) => DEPT_LOCAL.has(p))) return "department";
  }
  if (/^[a-z]+([._-][a-z]+)+$/.test(local)) return "personal"; // james.smith@ / john.paul.smith@
  // A plain first-name mailbox (james@) is a named human — personal by
  // definition — while odd unknown shapes stay "generic".
  if (/^[a-z][a-z0-9_]{1,63}$/.test(local)) return "personal";
  return "generic";
}

/**
 * Department/office inboxes (info@, support@, frontdesk@…) are shared company
 * mailboxes, not a person. They are never stored as a lead's email — the
 * address is parked in `generic_email` instead and the row keeps being re-hunted
 * for a real personal address.
 */
export function isGenericEmail(email: string): boolean {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const compact = local.replace(/[^a-z0-9]/g, "");
  if (DEPT_LOCAL.has(local) || DEPT_LOCAL.has(compact)) return true;
  // sales.team@ / info.desk@ — a department word in any part disqualifies it.
  return local.split(/[._-]/).some((p) => DEPT_LOCAL.has(p));
}

/**
 * Derive a person's name from a named mailbox: `john.smith@…` → "John Smith".
 * Only dotted/underscored first.last shapes qualify, the result must pass the
 * person-name filter, and department/role words (sales.team@, info.desk@) are
 * rejected so a shared mailbox never becomes a "person".
 */
export function nameFromEmail(email: string): string | null {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  if (!/^[a-z]+[._-][a-z]+([._-][a-z]+)?$/.test(local)) return null;
  const parts = local.split(/[._-]/);
  if (parts.some((p) => DEPT_LOCAL.has(p) || ROLE_LOCAL.has(p))) return null;
  const name = parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return isLikelyPersonName(name) ? name : null;
}

/**
 * "james@…" → "James": a plain first-name mailbox is exactly the person the
 * lead is missing. Only runs after every department/role word was excluded
 * (the Email column only ever holds person-name mailboxes), so `studio@` and
 * `bookings@` can never become a contact.
 */
export function firstFromEmail(email: string): string | null {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  if (!/^[a-z]{3,24}$/.test(local)) return null;
  if (!isLikelyFirstName(local)) return null;
  return local.charAt(0).toUpperCase() + local.slice(1);
}

/** personal > role > generic > department — candidate ranking for mailboxes. */
export function emailTypeRank(
  email: string,
  person?: { first?: string | null; last?: string | null } | null,
): number {
  const type = classifyEmailType(email, person);
  return type === "personal" ? 3 : type === "role" ? 2 : type === "generic" ? 1 : 0;
}

/** Boost mailboxes that match a name printed next to an owner/founder role. */
function ownerEmailBonus(
  email: string,
  owners: Array<{ first: string; last: string }>,
): number {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const compact = local.replace(/[^a-z0-9]/g, "");

  for (const { first, last } of owners) {
    if (!first) continue;
    const patterns = last
      ? [`${first}${last}`, `${first}${last[0]}`, `${first[0]}${last}`, `${last[0]}${first}`, first]
      : [first];
    if (patterns.includes(compact)) return 300;
    if (last && compact.includes(first) && compact.includes(last)) return 200;
    if (last && last.length >= 3 && compact.includes(last)) return 80;
    if (compact.includes(first)) return 40;
  }
  return 0;
}

function extractEmailsFromHtml(html: string): string[] {
  const $ = cheerio.load(html);

  // Priority 1: explicit mailto: links — most reliable for business contacts
  const mailtoEmails: string[] = [];
  $('a[href^="mailto:"], a[href^="MAILTO:"]').each((_, el) => {
    const href  = $(el).attr("href") || "";
    const email = href.replace(/^mailto:/i, "").split(/[?#]/)[0].trim().toLowerCase();
    if (isValidEmail(email)) mailtoEmails.push(email);
  });
  if (mailtoEmails.length > 0) {
    // Return best-scored email from mailto links
    return mailtoEmails.sort((a, b) => scoreEmail(b) - scoreEmail(a));
  }

  // Priority 2: JSON-LD structured data (schema.org ContactPoint, Organization)
  const jsonLdEmails: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html() || "{}");
      const extract = (obj: any) => {
        if (!obj || typeof obj !== "object") return;
        if (obj.email && isValidEmail(obj.email)) jsonLdEmails.push(obj.email.toLowerCase());
        if (obj.contactPoint?.email && isValidEmail(obj.contactPoint.email))
          jsonLdEmails.push(obj.contactPoint.email.toLowerCase());
        for (const v of Object.values(obj)) extract(v);
      };
      extract(data);
    } catch {}
  });
  if (jsonLdEmails.length > 0) {
    return Array.from(new Set(jsonLdEmails)).sort((a, b) => scoreEmail(b) - scoreEmail(a));
  }

  // Priority 3: page text with scripts/styles removed
  $("script, style, noscript, code, pre, header, footer, nav").remove();
  const text = $.html();
  const matches = text.match(EMAIL_REGEX) || [];
  const unique  = Array.from(new Set(matches.map((e) => e.toLowerCase()).filter(isValidEmail)));
  return unique.sort((a, b) => scoreEmail(b) - scoreEmail(a));
}

async function fetchPage(url: string, timeoutMs = 4000): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), timeoutMs);
    const res        = await fetch(url, {
      signal:   controller.signal,
      headers:  FETCH_HEADERS,
      redirect: "follow",
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("text")) return null;
    const buf = await res.arrayBuffer();
    return new TextDecoder().decode(buf.slice(0, 1_000_000)); // 1MB cap — footer contacts can sit past 256KB
  } catch {
    return null;
  }
}

// All common contact/about/privacy paths — covers 99% of small business sites.
// Exported so the contact enricher can fetch the SAME set in one pass instead
// of crawling twice (its own short list, then this one as a fallback).
export const CONTACT_PATHS = [
  "/contact",
  "/contact-us",
  "/about",
  "/about-us",
  "/reach-us",
  "/get-in-touch",
  "/info",
  "/email",
  "/support",
  "/team",
  "/staff",
  "/help",
  "/imprint",
  "/impressum",
  "/privacy-policy",
];

/**
 * Find same-origin contact/about/team links on a page. Small-business sites
 * often use non-standard paths (e.g. Shopify's /pages/contact-us), so fixed
 * path lists alone miss their owner bios and mailboxes.
 */
export function discoverContactLinks(html: string, origin: string, limit = 6): string[] {
  const $ = cheerio.load(html);
  const originUrl = new URL(origin);
  const found = new Set<string>();

  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
    const label = `${$(el).text()} ${$(el).attr("aria-label") ?? ""} ${$(el).attr("title") ?? ""}`;
    if (!/(contact|about|team|staff|people|leadership|our[- ]story|company|imprint|impressum)/i.test(`${href} ${label}`)) {
      return;
    }
    try {
      const url = new URL(href, origin);
      if (url.origin !== originUrl.origin) return;
      if (url.pathname === "/" || url.pathname === "") return;
      if (/\.(png|jpe?g|gif|svg|webp|pdf|zip|css|js)$/i.test(url.pathname)) return;
      if (/^\/contact(-us)?\/?$/i.test(url.pathname)) return; // already in CONTACT_PATHS
      url.hash = "";
      found.add(url.toString());
    } catch {
      // Ignore malformed links.
    }
  });

  return Array.from(found).slice(0, limit);
}

export async function findEmailForBusiness(websiteUrl: string): Promise<string | null> {
  const detailed = await findEmailForBusinessDetailed(websiteUrl);
  return detailed?.email ?? null;
}

/** Like findEmailForBusiness but also reports HOW the address was obtained —
 *  "pattern_guess" means the site published nothing and we confirmed a
 *  department address (info@/contact@/…) via SMTP probe or MX record. */
export async function findEmailForBusinessDetailed(
  websiteUrl: string,
  opts: {
    aggressive?: boolean;
    businessName?: string | null;
    /** Reuse pages already fetched by the contact enricher (saves a full round-trip). */
    prefetchedPages?: Array<string | null>;
  } = {},
): Promise<{ email: string; source: "website_scraped" | "pattern_guess" } | null> {
  if (!websiteUrl) return null;

  let base: URL;
  try {
    base = new URL(websiteUrl.startsWith("http") ? websiteUrl : `https://${websiteUrl}`);
  } catch {
    return null;
  }

  const origin = base.origin;
  const siteDomain = extractDomain(origin);

  // Homepage + ALL contact paths in one parallel round (7s budget) — small
  // business sites bury their address in the footer/contact page, and the old
  // sequential second pass routinely blew the caller's 18s timeout.
  const urls = [origin, ...CONTACT_PATHS.map((p) => `${origin}${p}`)];
  const pages: Array<string | null> = opts.prefetchedPages
    ? opts.prefetchedPages
    : (await Promise.allSettled(urls.map((u) => fetchPage(u, 7000)))).map((result) =>
        result.status === "fulfilled" ? result.value : null,
      );

  // extractAllEmailsFromHtml keeps footer/header text (where most small
  // businesses print their address), decodes "info [at] domain [dot] com",
  // and unpacks Cloudflare-obfuscated mailboxes.
  const collectEmails = (htmlPages: Array<string | null>): string[] => {
    const out: string[] = [];
    for (const html of htmlPages) {
      if (html) out.push(...extractAllEmailsFromHtml(html));
    }
    return out;
  };

  const onOwnDomain = (e: string) => isRelatedDomain(e.split("@")[1] ?? "", siteDomain);
  const onFreeMail = (e: string) => isFreeMailDomain(e.split("@")[1] ?? "");
  const isUsable = (e: string) => onOwnDomain(e) || onFreeMail(e);

  let allCandidates = collectEmails(pages);

  // Fixed paths missed? Follow the site's own contact/about/team links once.
  if (!opts.prefetchedPages && pages[0] && !allCandidates.some(isUsable)) {
    const extraLinks = discoverContactLinks(pages[0], origin, 6);
    if (extraLinks.length > 0) {
      const extra = await Promise.allSettled(extraLinks.map((u) => fetchPage(u, 5_000)));
      pages.push(...extra.map((result) => (result.status === "fulfilled" ? result.value : null)));
      allCandidates = collectEmails(pages);
    }
  }

  const unique = Array.from(new Set(allCandidates));
  // Keep only the business's own domain + free-mail inboxes it publishes.
  // A trade directory or template vendor address is not this business's email.
  const pool = unique.filter(isUsable);
  const ownerNames = extractOwnerNames(pages, opts.businessName ?? null);

  // Rank published addresses: personal > role > generic > department, and
  // within a tier by score — a real person always beats info@, and a named
  // mailbox (john.smith@) never loses to a compound dept one (sales.team@).
  const topOwner = ownerNames[0] ?? null;
  const scrapedRanked = pool
    .map((email) => ({
      email,
      score: scoreEmail(email) + ownerEmailBonus(email, ownerNames),
      rank: emailTypeRank(email, topOwner ? { first: topOwner.first, last: topOwner.last } : null),
    }))
    .sort((a, b) => b.rank - a.rank || b.score - a.score);
  const scraped = scrapedRanked[0]?.email ?? null;
  const scrapedScore = scrapedRanked[0]?.score ?? 0;

  // A named/personal address printed on the site is the best possible outcome.
  // Role mailboxes (owner@/director@) do NOT stop here — we still try to learn
  // the actual human's name and enumerate their mailbox below.
  if (scraped && scrapedScore >= 100 && !isGenericEmail(scraped)) return { email: scraped, source: "website_scraped" };

  // Site shows only a generic address (or nothing) → enumerate the domain's
  // mailboxes over SMTP the way the pros do: build a priority list (printed
  // names → role addresses → department addresses), RCPT TO-probe each against
  // the MX, and take the FIRST one the server confirms — because the list is
  // score-ordered, the first hit IS the best mailbox on the domain. On a
  // catch-all server everything is accepted, so the top candidate wins instantly.
  if (siteDomain && isFirmWebsite(origin) && !SKIP_DOMAINS.some((d) => siteDomain === d || siteDomain.endsWith(`.${d}`))) {
    const mxHost = await resolveBestMx(siteDomain).catch(() => null);
    if (mxHost) {
      // Priority list — order IS the selection rule (score descending).
      const candidates: string[] = [];
      for (const { first, last } of ownerNames.slice(0, 3)) {
        candidates.push(`${first}.${last}@${siteDomain}`); // named human (100)
        if (last) {
          candidates.push(`${first}${last}@${siteDomain}`);
          candidates.push(`${first[0]}${last}@${siteDomain}`);
        }
        candidates.push(`${first}@${siteDomain}`);
      }
      if (opts.aggressive) {
        for (const r of ["owner", "president", "director", "manager"]) // role (90)
          candidates.push(`${r}@${siteDomain}`);
      }
      // Department inboxes (info@/contact@…) are deliberately NOT probed: a
      // shared company mailbox is never stored as a lead's email, so probing it
      // would only burn the budget meant for named humans and role addresses.

      const maxProbes = opts.aggressive ? 14 : 8;
      let smtpAlive = true;
      let probeCount = 0;
      for (const email of Array.from(new Set(candidates))) {
        if (!smtpAlive || probeCount >= maxProbes) break;
        probeCount++;
        const probe = await smtpProbeHost(mxHost, email, `lf_probe_${Date.now()}@${siteDomain}`, 1_200);
        if (probe === "smtp_verified" || probe === "catch_all") return { email, source: "pattern_guess" };
        if (probe === "invalid") continue; // mailbox rejected — next candidate
        smtpAlive = false;                 // port 25 dead — probing is pointless now
      }

      // What the site actually publishes beats any unverifiable guess —
      // unless it is a department inbox, which we never hand back.
      if (scraped && !isGenericEmail(scraped)) return { email: scraped, source: "website_scraped" };

      // MX exists but we couldn't confirm a specific mailbox (port 25 blocked
      // or probe budget spent) → the classic best-guess address still receives.
      if ((!smtpAlive || probeCount >= maxProbes) && candidates.length > 0) {
        const bestGuess = candidates.find((c) => !isGenericEmail(c));
        if (bestGuess) return { email: bestGuess, source: "pattern_guess" };
      }
      return null; // every candidate actively rejected — don't invent addresses
    }
  }

  // No firm domain/MX to probe — hand back whatever the site published
  // (department inboxes excluded: info@ is never a lead's email).
  if (scraped && !isGenericEmail(scraped)) return { email: scraped, source: "website_scraped" };

  return null;
}

// ─── Owner/person name extraction ─────────────────────────────────────────────
// Names must be printed near a role word (Owner, Founder, Manager…) and pass
// the person-name filter in person-extractor.ts. Candidate scores rank them:
// founders/owners first, then directors/managers, then generic team entries.
function extractOwnerNames(
  pages: Array<string | null>,
  businessName?: string | null,
): Array<{ first: string; last: string }> {
  const found = new Map<string, { first: string; last: string; score: number }>();
  for (const html of pages) {
    if (!html) continue;
    for (const candidate of extractPersonCandidatesFromHtml(html, { businessName, limit: 10 })) {
      if (candidate.score < 40) continue; // manager or above — skip team noise
      const first = cleanToken(candidate.firstName);
      const last = cleanToken(candidate.lastName);
      if (!first || !last) continue;
      const key = `${first}.${last}`;
      const existing = found.get(key);
      if (!existing || candidate.score > existing.score) {
        found.set(key, { first, last, score: candidate.score });
      }
    }
  }
  return Array.from(found.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ first, last }) => ({ first, last }));
}

/** Soft DNS validation — checks domain has active mail servers */
export async function hasMXRecord(email: string): Promise<boolean> {
  const domain = email.includes("@") ? email.split("@")[1] : email;
  if (!domain) return false;
  try {
    const records = await dns.resolveMx(domain);
    return records.length > 0;
  } catch {
    return false;
  }
}

export type EmailVerificationStatus =
  | "smtp_verified"
  | "catch_all"
  | "mx_verified"
  | "invalid"
  | "unverified";

export interface EmailVerifyResult {
  valid: boolean;
  status: EmailVerificationStatus;
  mxHost: string | null;
}

// ── MX resolution with transient-failure awareness ───────────────────────────
// A DNS timeout or throttled resolver must NOT be read as "domain has no MX" —
// that bogus verdict silently marks thousands of real mailboxes invalid.
// lookupMx distinguishes: host found / authoritatively none / transient
// (retry later). Successful answers are cached in-process; confirmed "no MX"
// answers get a short negative cache; transient failures are never cached.
const mxCache = new Map<string, string>();            // domain → best MX host
const noMxCache = new Map<string, number>();          // domain → checked-at (10 min TTL)
const MX_NEGATIVE_TTL_MS = 10 * 60_000;

type MxLookup =
  | { kind: "host"; host: string }
  | { kind: "no_mx" }
  | { kind: "transient" };

/** ENOTFOUND/ENODATA are authoritative "no such record"; anything else (and a
 *  missing code) is a resolver hiccup — retry, never conclude "no MX". */
function isTransientDnsCode(code: string | undefined): boolean {
  if (!code) return true;
  return code !== "ENOTFOUND" && code !== "ENODATA";
}

async function lookupMx(domain: string): Promise<MxLookup> {
  const cached = mxCache.get(domain);
  if (cached) return { kind: "host", host: cached };
  const negAt = noMxCache.get(domain);
  if (negAt !== undefined && Date.now() - negAt < MX_NEGATIVE_TTL_MS) return { kind: "no_mx" };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const records = await dns.resolveMx(domain);
      if (records.length > 0) {
        records.sort((a, b) => a.priority - b.priority);
        const host = records[0].exchange;
        mxCache.set(domain, host);
        return { kind: "host", host };
      }
      // No MX records → RFC 5321 implicit MX: fall back to the domain's A record.
      let addrs: string[] = [];
      try {
        addrs = await dns.resolve4(domain);
      } catch (aErr) {
        if (isTransientDnsCode((aErr as NodeJS.ErrnoException)?.code)) throw aErr; // retry
      }
      if (addrs.length > 0) {
        mxCache.set(domain, domain);
        return { kind: "host", host: domain };
      }
      noMxCache.set(domain, Date.now());
      return { kind: "no_mx" };
    } catch (err) {
      if (!isTransientDnsCode((err as NodeJS.ErrnoException)?.code)) {
        noMxCache.set(domain, Date.now());
        return { kind: "no_mx" };
      }
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }
  return { kind: "transient" };
}

async function resolveBestMx(domain: string): Promise<string | null> {
  const r = await lookupMx(domain);
  return r.kind === "host" ? r.host : null;
}

function smtpProbeHost(
  mxHost: string,
  targetEmail: string,
  bogusEmail: string,
  timeoutMs = 4000,
): Promise<"smtp_verified" | "catch_all" | "invalid" | "unreachable"> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: mxHost, port: 25 });
    let step = 0;
    let buffer = "";
    let done = false;
    let targetAccepted = false;

    const finish = (res: "smtp_verified" | "catch_all" | "invalid" | "unreachable") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.write("QUIT\r\n"); } catch {}
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => finish("unreachable"), timeoutMs);

    socket.on("error", () => finish("unreachable"));
    socket.on("timeout", () => finish("unreachable"));
    socket.on("close", () => finish("unreachable"));

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!/^\d{3}[ -]/.test(line)) continue;
        // Wait for final line of multi-line SMTP reply (space after 3 digits)
        if (line[3] === "-") continue;
        const code = parseInt(line.slice(0, 3), 10);

        if (step === 0) {
          if (code !== 220) return finish("unreachable");
          step = 1;
          socket.write("EHLO leadfinder.local\r\n");
        } else if (step === 1) {
          if (code < 200 || code >= 400) return finish("unreachable");
          step = 2;
          socket.write("MAIL FROM:<verify@leadfinder.local>\r\n");
        } else if (step === 2) {
          if (code < 200 || code >= 400) return finish("unreachable");
          step = 3;
          socket.write(`RCPT TO:<${targetEmail}>\r\n`);
        } else if (step === 3) {
          if (code === 250 || code === 251) {
            targetAccepted = true;
            step = 4;
            socket.write(`RCPT TO:<${bogusEmail}>\r\n`);
          } else if (code >= 500 && code < 600) {
            return finish("invalid");
          } else {
            return finish("unreachable");
          }
        } else if (step === 4) {
          if (!targetAccepted) return finish("unreachable");
          if (code === 250 || code === 251) return finish("catch_all");
          return finish("smtp_verified");
        }
      }
    });
  });
}

/**
 * Verifies an email without AI:
 * 1. Syntax check
 * 2. Live DNS MX check
 * 3. Optional SMTP RCPT TO handshake + catch-all detection (falls back to mx_verified if port 25 is blocked)
 */
export async function verifyEmailAddress(
  email: string,
  opts: { smtpCheck?: boolean } = {},
): Promise<EmailVerifyResult> {
  if (!isValidEmail(email)) {
    return { valid: false, status: "invalid", mxHost: null };
  }
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) return { valid: false, status: "invalid", mxHost: null };

  const mx = await lookupMx(domain);
  if (mx.kind === "transient") {
    // DNS couldn't answer (timeout/throttling) — UNKNOWN, not invalid.
    // The caller may recheck; a real mailbox is never condemned on a hiccup.
    return { valid: false, status: "unverified", mxHost: null };
  }
  if (mx.kind === "no_mx") {
    // Authoritative: the domain publishes no mail exchanger at all.
    return { valid: false, status: "invalid", mxHost: null };
  }

  if (opts.smtpCheck === false) {
    return { valid: true, status: "mx_verified", mxHost: mx.host };
  }

  const bogus = `lf_check_${Math.random().toString(36).slice(2, 10)}@${domain}`;
  const probe = await smtpProbeHost(mx.host, email, bogus, 4000);

  if (probe === "invalid") return { valid: false, status: "invalid", mxHost: mx.host };
  if (probe === "smtp_verified") return { valid: true, status: "smtp_verified", mxHost: mx.host };
  if (probe === "catch_all") return { valid: true, status: "catch_all", mxHost: mx.host };
  // Port 25 unreachable / greylisted: the MX exists but the mailbox couldn't
  // be confirmed — retryable, and never treated as a fake address.
  return { valid: true, status: "mx_verified", mxHost: mx.host };
}

// ─── Investor / Decision-Maker Email Finder ───────────────────────────────────
const INVESTOR_LOCAL_BONUS = new Set([
  "pitch", "deals", "deal", "invest", "investments", "founders", "founder",
  "submissions", "submit", "hello", "hi", "contact", "team", "info", "ir",
  "partners", "partner", "ventures", "capital",
]);

const INVESTOR_PATHS = [
  "/team",
  "/people",
  "/partners",
  "/investment-team",
  "/about",
  "/about-us",
  "/contact",
  "/contact-us",
  "/pitch",
  "/founders",
];

const SOCIAL_PROFILE_HOSTS = [
  "linkedin.com", "twitter.com", "x.com", "facebook.com", "instagram.com",
  "crunchbase.com", "angel.co", "wellfound.com", "signal.nfx.com", "youtube.com",
  "github.com", "medium.com", "substack.com",
];

export function isFirmWebsite(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url.startsWith("http") ? url : `https://${url}`).hostname.toLowerCase();
    return !SOCIAL_PROFILE_HOSTS.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function extractDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url.startsWith("http") ? url : `https://${url}`).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * True when an email's domain plausibly belongs to the SAME brand as the
 * business's own site. Small businesses routinely run the website on one
 * domain and mail on another ("quickdrainclear.com" vs
 * "info@quickdrainclear.co.uk", "…heatingsolutionsltd.co.uk" vs
 * "…heatingsolutions.co.uk"), and our own-domain filter was throwing those
 * real addresses away. Trade-directory domains ("plumbing.co.uk",
 * "yell.com") still fail the shared-brand check.
 */
export function isRelatedDomain(
  emailDomain: string | null | undefined,
  siteDomain: string | null | undefined,
): boolean {
  const a = (emailDomain ?? "").toLowerCase().replace(/^www\./, "");
  const b = (siteDomain ?? "").toLowerCase().replace(/^www\./, "");
  if (!a || !b) return false;
  if (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return true;

  const labelA = a.split(".")[0] ?? "";
  const labelB = b.split(".")[0] ?? "";
  if (labelA === labelB) return true;

  // Containment only counts for long brand tokens, so a short generic word
  // like "plumbing" can never ride in on "…plumbing.co.uk".
  const [short, long] = labelA.length <= labelB.length ? [labelA, labelB] : [labelB, labelA];
  return short.length >= 10 && long.includes(short);
}

function cleanToken(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function extractAllEmailsFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const found = new Set<string>();

  // 0. Cloudflare-obfuscated addresses: <a data-cfemail="hex"> or <span data-cfemail>.
  // Many small-business sites hide the owner's real mailbox this way.
  $("[data-cfemail]").each((_, el) => {
    const encoded = $(el).attr("data-cfemail");
    if (!encoded || !/^[0-9a-f]+$/i.test(encoded)) return;
    try {
      const bytes = Buffer.from(encoded, "hex");
      if (bytes.length < 2) return;
      const key = bytes[0];
      const email = Array.from(bytes.subarray(1))
        .map((byte) => String.fromCharCode(byte ^ key))
        .join("");
      if (isValidEmail(email)) found.add(email.toLowerCase());
    } catch {
      // Ignore malformed payloads.
    }
  });

  // 1. mailto: links
  $('a[href^="mailto:"], a[href^="MAILTO:"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const email = href.replace(/^mailto:/i, "").split(/[?#]/)[0].trim().toLowerCase();
    if (isValidEmail(email)) found.add(email);
  });

  // 2. JSON-LD
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html() || "{}");
      const walk = (obj: unknown) => {
        if (!obj || typeof obj !== "object") return;
        const rec = obj as Record<string, unknown>;
        if (typeof rec.email === "string" && isValidEmail(rec.email)) found.add(rec.email.toLowerCase());
        for (const v of Object.values(rec)) walk(v);
      };
      walk(data);
    } catch {}
  });

  // 3. Visible HTML (keep header/footer because VC pitch/contact emails live there)
  $("script, style, noscript, code, pre").remove();
  const bodyHtml = $.html();
  const matches = bodyHtml.match(EMAIL_REGEX) || [];
  for (const m of matches) {
    const e = m.toLowerCase();
    if (isValidEmail(e)) found.add(e);
  }

  // 4. Common obfuscation: name [at] domain [dot] com
  const text = $.text();
  const obfMatches = text.match(/[a-zA-Z0-9._%+\-]+\s*(?:\[at\]|\(at\))\s*[a-zA-Z0-9.\-]+\s*(?:\[dot\]|\(dot\))\s*[a-zA-Z]{2,}/gi) || [];
  for (const raw of obfMatches) {
    const norm = raw
      .replace(/\s*(?:\[at\]|\(at\))\s*/gi, "@")
      .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, ".")
      .toLowerCase();
    if (isValidEmail(norm)) found.add(norm);
  }

  return Array.from(found);
}

function scorePersonEmail(
  email: string,
  first: string,
  last: string,
  firmDomain: string | null,
): number {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain) return 0;

  let score = 0;
  if (firmDomain && (domain === firmDomain || domain.endsWith(`.${firmDomain}`))) {
    score += 40;
  }

  const localClean = cleanToken(local);
  if (first && last) {
    const patterns = [
      `${first}${last}`,
      `${first}.${last}`,
      `${first}_${last}`,
      `${first[0]}${last}`,
      `${first[0]}.${last}`,
      `${first}${last[0]}`,
    ];
    if (patterns.some((p) => local === p || localClean === cleanToken(p))) {
      return score + 250;
    }
  }
  if (first && first.length >= 2 && (local === first || localClean === first)) {
    return score + 200;
  }
  if (last && last.length >= 3 && localClean.includes(last)) {
    return score + 160;
  }
  if (first && first.length >= 3 && localClean.includes(first)) {
    return score + 140;
  }
  if (INVESTOR_LOCAL_BONUS.has(local)) {
    return score + 100;
  }
  if (/^[a-z]+\.[a-z]+$/.test(local)) {
    return score + 60;
  }
  return score + 20;
}

export interface PersonEmailResult {
  email: string;
  verified: boolean;
  source: "website_scraped" | "team_page" | "pattern_inferred" | "web_snippet";
  emailStatus: EmailVerificationStatus;
}

export async function findEmailForPerson(opts: {
  websiteUrl?: string | null;
  profileUrl?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  allowPatternFallback?: boolean;
  verifySmtp?: boolean;
}): Promise<PersonEmailResult | null> {
  const first = cleanToken(opts.firstName);
  const last = cleanToken(opts.lastName);

  const candidateSite = isFirmWebsite(opts.websiteUrl)
    ? opts.websiteUrl!
    : isFirmWebsite(opts.profileUrl)
      ? opts.profileUrl!
      : null;

  if (!candidateSite) return null;

  let base: URL;
  try {
    base = new URL(candidateSite.startsWith("http") ? candidateSite : `https://${candidateSite}`);
  } catch {
    return null;
  }

  const origin = base.origin;
  const firmDomain = extractDomain(origin);

  const urlsToCheck = new Set<string>();
  if (isFirmWebsite(opts.profileUrl)) {
    urlsToCheck.add(
      opts.profileUrl!.startsWith("http") ? opts.profileUrl! : `https://${opts.profileUrl!}`,
    );
  }
  urlsToCheck.add(origin);
  for (const p of INVESTOR_PATHS.slice(0, 6)) {
    urlsToCheck.add(`${origin}${p}`);
  }

  const pages = await Promise.allSettled(
    Array.from(urlsToCheck).map(async (u) => ({ url: u, html: await fetchPage(u, 4500) })),
  );

  const candidates: Array<{ email: string; score: number; fromTeam: boolean }> = [];
  for (const res of pages) {
    if (res.status !== "fulfilled" || !res.value.html) continue;
    const isTeam = /\/(team|people|partners|leadership)/i.test(res.value.url);
    const emails = extractAllEmailsFromHtml(res.value.html);
    for (const email of emails) {
      candidates.push({
        email,
        score: scorePersonEmail(email, first, last, firmDomain),
        fromTeam: isTeam,
      });
    }
  }

  // Try remaining paths if nothing found yet
  if (candidates.length === 0) {
    for (const p of INVESTOR_PATHS.slice(6)) {
      const html = await fetchPage(`${origin}${p}`, 3500);
      if (!html) continue;
      const emails = extractAllEmailsFromHtml(html);
      for (const email of emails) {
        candidates.push({
          email,
          score: scorePersonEmail(email, first, last, firmDomain),
          fromTeam: false,
        });
      }
      if (candidates.length > 0) break;
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    const check = await verifyEmailAddress(best.email, { smtpCheck: opts.verifySmtp !== false });
    return {
      email: best.email,
      verified: check.valid,
      source: best.fromTeam ? "team_page" : "website_scraped",
      emailStatus: check.status,
    };
  }

  // Optional pattern fallback when domain has active MX records and name is known
  if (opts.allowPatternFallback && firmDomain && first) {
    const mxHost = await resolveBestMx(firmDomain);
    if (mxHost) {
      const patterns = last
        ? [
            `${first}.${last}@${firmDomain}`,
            `${first}@${firmDomain}`,
            `${first[0]}${last}@${firmDomain}`,
          ]
        : [`${first}@${firmDomain}`];

      // If SMTP check is enabled, test patterns to find an actually accepted address
      if (opts.verifySmtp !== false) {
        for (const pEmail of patterns) {
          const check = await verifyEmailAddress(pEmail, { smtpCheck: true });
          if (check.status === "smtp_verified") {
            return {
              email: pEmail,
              verified: true,
              source: "pattern_inferred",
              emailStatus: "smtp_verified",
            };
          }
          if (check.status === "catch_all" || check.status === "mx_verified") {
            return {
              email: patterns[0],
              verified: false,
              source: "pattern_inferred",
              emailStatus: check.status,
            };
          }
        }
      }

      return {
        email: patterns[0],
        verified: false,
        source: "pattern_inferred",
        emailStatus: "mx_verified",
      };
    }
  }

  return null;
}

export { fetchPage, extractAllEmailsFromHtml };
