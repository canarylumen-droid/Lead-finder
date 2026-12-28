import * as cheerio from "cheerio";
import { promises as dns } from "dns";
import net from "net";
import pLimit from "p-limit";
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
  "you@startup.com", "you@company.com", "name@startup.com",
]);

// Template/placeholder local parts (you@startup.com, your@email.com, name@…).
const PLACEHOLDER_LOCAL_RE =
  /^(you|your|yourname|name|email|user|username|test|demo|sample|example|johndoe|janedoe|jdoe|john\.?doe|jane\.?doe|first\.?last|last\.?first|firstname|lastname|your\.?email|your\.?name|cooperation|coop)([._-].*)?$/i;

// Shared/department inboxes that are not a decision-maker or investor contact.
// Role inboxes that ARE useful for investor outreach (info@, contact@, hello@,
// pitch@, deals@, founders@, partners@, team@, office@, enquiries@) stay allowed.
const BLOCKED_CONTACT_LOCAL_RE =
  /^(support|sales|marketing|press|media|pr|jobs?|careers?|hiring|hr|legal|privacy|policy|policies|terms|security|abuse|billing|accounts?|accounting|invoices?|clientservices?|customers?|customercare|help|helpdesk|webmaster|postmaster|newsletter|news|events?|admissions|noreply|no-?reply|notifications?|alerts?|reception|frontdesk|services?|cooperation|coop|ibd|partnering|sponsorship|exhibitor|registration|subscribe)([._-].*)?$/i;
const BLOCKED_CONTACT_SUBSTR_RE =
  /(subscription|attendee|privacy|policy|customercare|clientservice|noreply|newsletter|webmaster|postmaster|no-?reply|cooperation)/i;

// Firm-level rows may only use a genuine shared role / pitch / department
// mailbox on the firm's own domain. Personal-looking compound locals
// (alloy.health@, jane.doe@) and vague ones (cooperation@, ibd@) are rejected.
const FIRM_CONTACT_LOCAL_RE =
  /^(info|contact|hello|hi|team|partners?|founders?|pitch|deck|deals?|invest(?:ments?|ing|or|ors|mentteam)?|submit|office|enquiries|enquiry|inquiries|inquiry|business|admin|general|mail|email|connect|opportunit(?:y|ies)|newbusiness|startups?|funding|capital|ventures?|vc|fund|ir|investorrelations)$/i;

// Public-sector / education / healthcare-system domains never make good
// investor contacts (NHS, government, universities, state schools).
const PUBLIC_SECTOR_DOMAIN_RE =
  /(^|\.)(gov|edu|mil|nhs|police|parliament|europa)\./i;
const PUBLIC_SECTOR_CCTLD_RE =
  /\.(gov|edu|mil|nhs|police|ac)\.[a-z]{2}$/i;

export function isPublicSectorDomain(domain: string | null | undefined): boolean {
  const d = (domain || "").toLowerCase().replace(/^www\./, "");
  if (!d) return true;
  return PUBLIC_SECTOR_DOMAIN_RE.test(d) || PUBLIC_SECTOR_CCTLD_RE.test(d);
}

export function isBlockedContactLocal(local: string): boolean {
  const l = (local || "").toLowerCase();
  if (!l) return true;
  return BLOCKED_CONTACT_LOCAL_RE.test(l) || BLOCKED_CONTACT_SUBSTR_RE.test(l);
}

export type InvestorRowKind = "firm" | "person";

export interface ContactableEmailOpts {
  /** "firm" (default) = company-level row using a role/pitch inbox. */
  rowKind?: InvestorRowKind;
  firstName?: string | null;
  lastName?: string | null;
}

/**
 * True when an address is a plausible investor contact:
 *  - syntactically valid, not a placeholder
 *  - never free-mail (gmail/outlook/…) and never public-sector (.gov/.edu/.nhs)
 *  - hosted on the firm's own (or related) domain when siteDomain is known
 *  - firm rows: whitelisted role / pitch / department inbox only
 *  - person rows: must match the named person's first/last name
 */
export function isContactableInvestorEmail(
  email: string,
  siteDomain?: string | null,
  opts: ContactableEmailOpts = {},
): boolean {
  if (!isValidEmail(email)) return false;
  const lower = email.toLowerCase();
  const [local, domain] = lower.split("@");
  if (!local || !domain) return false;
  if (isFreeMailDomain(domain)) return false;
  if (isPublicSectorDomain(domain)) return false;
  if (isBlockedContactLocal(local)) return false;
  if (siteDomain) {
    const site = siteDomain.toLowerCase().replace(/^www\./, "");
    if (!site || !isRelatedDomain(domain, site)) return false;
  }

  if (opts.rowKind === "person") {
    const hasFirst = Boolean(cleanToken(opts.firstName));
    const hasLast = Boolean(cleanToken(opts.lastName));
    if (!hasFirst && !hasLast) return false;
    if (!emailMatchesPersonName(lower, opts.firstName, opts.lastName)) return false;
    return true;
  }

  // Firm-level row: role / pitch / department whitelist only. Reject compound
  // locals ("alloy.health@", "jane.doe@").
  if (/[._-]/.test(local)) return false;
  return FIRM_CONTACT_LOCAL_RE.test(local);
}

export function isFirmContactLocal(local: string): boolean {
  const l = (local || "").toLowerCase();
  return Boolean(l) && !/[._-]/.test(l) && FIRM_CONTACT_LOCAL_RE.test(l) && !isBlockedContactLocal(l);
}

// Small businesses often publish a free-mail address as their real contact,
// but investor leads must be contactable on a firm/company domain — free-mail
// rows (gmail/outlook/…) are rejected app-wide.
const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk",
  "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "yahoo.fr",
  "yahoo.de", "yahoo.in", "ymail.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net",
  "gmx.de", "gmx.org", "mail.com", "zoho.com", "zohomail.com", "yandex.com",
  "yandex.ru", "mail.ru", "inbox.com", "fastmail.com", "tutanota.com",
  "qq.com", "163.com", "126.com",
  // Social / link-in-bio hosts are never a firm contact domain.
  "vk.com", "vk.ru", "ok.ru", "t.me", "telegram.me", "linktr.ee", "about.me",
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
  if (PLACEHOLDER_LOCAL_RE.test(local)) return false;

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

// Global HTTP fetch concurrency cap. Scrapers fan out many page fetches at
// once (40 sites × 10 paths = 400 sockets) which exhausts the OS/undici
// connection pool and makes every request time out. A single shared queue
// keeps sockets healthy and makes fetches dramatically more reliable.
const fetchLimit = pLimit(Math.max(4, Number(process.env.FETCH_CONCURRENCY || 64)));

// Many VC sites only answer on one of the two host spellings (bare vs www. —
// e.g. tauventures.com fails while www.tauventures.com loads). Remember which
// spelling answered for a host so subpage fetches go straight to it instead of
// burning another timeout on the dead variant.
const preferredHostByBase = new Map<string, string>();

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

function alternateHostUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || /^\d+(\.\d+){3}$/.test(host) || host.includes(":") || host.includes("[")) return null;
    const labels = host.split(".");
    // Only toggle between "example.com" and "www.example.com"; leave deeper
    // subdomains (careers.example.com) untouched.
    if (!(host.startsWith("www.") || labels.length === 2)) return null;
    const altHost = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    if (!altHost.includes(".")) return null;
    const alt = new URL(u.toString());
    alt.hostname = altHost;
    return alt.toString();
  } catch {
    return null;
  }
}

function preferredUrlFor(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const base = stripWww(host);
    const preferred = preferredHostByBase.get(base);
    if (preferred && (host === base || host === `www.${base}`) && preferred !== host) {
      const swapped = new URL(u.toString());
      swapped.hostname = preferred;
      return swapped.toString();
    }
  } catch {}
  return rawUrl;
}

function looksLikeHtmlResponse(contentType: string | null): boolean {
  // Some servers omit Content-Type entirely — accept and let the body speak.
  if (!contentType) return true;
  return /(text\/|html|xml|json)/i.test(contentType);
}

async function readTextCapped(res: Response, maxBytes = 1_000_000): Promise<string> {
  const body = res.body;
  if (!body) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      const remaining = maxBytes - total;
      if (value.length >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } finally {
    // Stop downloading the rest of oversized pages and free the socket.
    try {
      await reader.cancel();
    } catch {}
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder("utf-8").decode(merged);
}

function fetchDebugLog(url: string, info: string) {
  if (process.env.LEAD_DEBUG) console.log(`[fetch-debug] ${url} | ${info}`);
}

async function fetchPageAttempt(url: string, timeoutMs: number): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: FETCH_HEADERS,
      redirect: "follow",
    });
    if (!res.ok) {
      fetchDebugLog(url, `HTTP ${res.status}`);
      try {
        await res.body?.cancel();
      } catch {}
      return null;
    }
    if (!looksLikeHtmlResponse(res.headers.get("content-type"))) {
      fetchDebugLog(url, `bad content-type ${res.headers.get("content-type")}`);
      try {
        await res.body?.cancel();
      } catch {}
      return null;
    }
    const html = await readTextCapped(res, 1_000_000); // 1MB cap — footer contacts can sit past 256KB
    if (!html || html.trim().length === 0) {
      fetchDebugLog(url, `empty body (${html?.length ?? 0} chars)`);
      return null;
    }
    try {
      // Use the final URL (after redirects): if bare.example redirects to
      // www.example, remember www so subpages skip the redirect hop.
      const finalUrl = res.url || url;
      const host = new URL(finalUrl).hostname.toLowerCase();
      const base = stripWww(host);
      if (host === base || host === `www.${base}`) preferredHostByBase.set(base, host);
    } catch {}
    return html;
  } catch (err: any) {
    const cause = err?.cause;
    fetchDebugLog(
      url,
      `ERR ${err?.name || "Error"} ${err?.message || err}${cause ? ` cause=${cause.code || cause.name || ""}:${cause.message || ""}` : ""}`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPage(url: string, timeoutMs = 4000): Promise<string | null> {
  // Never give up on a live-but-slow site in 3–4s: fonts/scripts/tracking make
  // real VC homepages routinely take 5–8s. Keep a floor so legacy calls with
  // short budgets still succeed.
  const effectiveTimeout = Math.max(7000, timeoutMs);
  return fetchLimit(async () => {
    const primaryUrl = preferredUrlFor(url);
    const html = await fetchPageAttempt(primaryUrl, effectiveTimeout);
    if (html) return html;
    // If we already know which host spelling answers for this domain, the URL
    // we just tried WAS that spelling — the page itself is missing, so retrying
    // the dead spelling would only burn another timeout. Only probe the
    // alternate spelling when nothing is known about this host yet.
    try {
      const base = stripWww(new URL(primaryUrl).hostname);
      if (preferredHostByBase.has(base)) return null;
    } catch {}
    const altUrl = alternateHostUrl(primaryUrl);
    if (!altUrl || altUrl === primaryUrl) return null;
    return fetchPageAttempt(altUrl, Math.max(5000, Math.min(effectiveTimeout, 7000)));
  });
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

/**
 * Pick the handful of same-origin pages worth fetching for an investor firm:
 * team/people/partners first, then about/contact, then pitch/portfolio pages.
 * Keeps crawling fast (one homepage + <=5 subpages) while still finding team
 * emails, contact inboxes and pitch forms.
 */
export function discoverInvestorSubpages(
  html: string,
  origin: string,
  limit = 5,
): string[] {
  const $ = cheerio.load(html);
  const originUrl = new URL(origin);
  const buckets: [Set<string>, Set<string>, Set<string>] = [new Set(), new Set(), new Set()];
  const reserved = new Set<string>([
    "/", "/contact", "/contact-us", "/about", "/about-us", "/team", "/people",
    "/partners", "/pitch", "/submit", "/apply",
  ]);

  $("a[href]").each((_, el) => {
    const raw = ($(el).attr("href") || "").trim();
    if (!raw || raw.startsWith("#") || raw.startsWith("mailto:") || raw.startsWith("tel:")) return;
    const label = `${$(el).text()} ${$(el).attr("aria-label") ?? ""} ${$(el).attr("title") ?? ""}`;
    let url: URL;
    try {
      url = new URL(raw, origin);
    } catch {
      return;
    }
    if (url.origin !== originUrl.origin) return;
    if (/\.(png|jpe?g|gif|svg|webp|pdf|zip|css|js|ico|mp4|webm)$/i.test(url.pathname)) return;
    if (/\/(privacy|terms|legal|cookie|login|signin|signup|register|careers?|jobs?|blog|news)(\/|$)/i.test(url.pathname)) return;
    if (/^\/(wp-admin|wp-content|wp-json|feed|tag|category|author)(\/|$)/i.test(url.pathname)) return;
    url.hash = "";
    url.search = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || reserved.has(path.toLowerCase())) return;
    const probe = `${path} ${label}`;
    const full = `${origin}${path}`;
    if (/(team|people|partners|leadership|investment[-_ ]team|our[-_ ]team|who[-_ ]we[-_ ]are|founders|founder[-_ ]team)/i.test(probe)) {
      buckets[0].add(full);
    } else if (/(about|company|contact|reach[-_ ]us|get[-_ ]in[-_ ]touch|imprint|impressum)/i.test(probe)) {
      buckets[1].add(full);
    } else if (/(pitch|submit|apply|deck|portfolio|companies|investments|approach|strategy|focus)/i.test(probe)) {
      buckets[2].add(full);
    }
  });

  const picked: string[] = [];
  for (const b of buckets) {
    for (const u of b) {
      if (picked.length >= limit) break;
      if (!picked.includes(u)) picked.push(u);
    }
  }

  // Fallbacks only when the homepage exposed too few useful links.
  const defaults = [
    "/team", "/people", "/about", "/about-us", "/contact", "/contact-us",
    "/partners", "/pitch", "/submit",
  ];
  for (const p of defaults) {
    if (picked.length >= limit) break;
    const u = `${origin}${p}`;
    if (!picked.includes(u)) picked.push(u);
  }
  return picked.slice(0, limit);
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
        const probe = await smtpProbeSafe(mxHost, email, `lf_probe_${Date.now()}@${siteDomain}`, 1_200);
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

// Port 25 is blocked on many networks/hosts. Probing every address for 3-4s
// would stall the whole pipeline, so after one unreachable probe we skip SMTP
// handshakes for a cooldown and rely on DNS MX verification (mx_verified).
let smtpBlockedUntil = 0;
const SMTP_BLOCK_COOLDOWN_MS = 10 * 60_000;

async function smtpProbeSafe(
  mxHost: string,
  targetEmail: string,
  bogusEmail: string,
  timeoutMs = 1_500,
): Promise<"smtp_verified" | "catch_all" | "invalid" | "unreachable"> {
  if (Date.now() < smtpBlockedUntil) return "unreachable";
  const probe = await smtpProbeHost(mxHost, targetEmail, bogusEmail, timeoutMs);
  if (probe === "unreachable") smtpBlockedUntil = Date.now() + SMTP_BLOCK_COOLDOWN_MS;
  return probe;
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
// Short-lived in-process verification result cache (same address is often
// re-checked across scrapers/sessions — avoids duplicate DNS + SMTP probes).
const verifyCache = new Map<string, { at: number; result: EmailVerifyResult }>();
const VERIFY_CACHE_TTL = 10 * 60_000;

export async function verifyEmailAddress(
  email: string,
  opts: { smtpCheck?: boolean } = {},
): Promise<EmailVerifyResult> {
  if (!isValidEmail(email)) {
    return { valid: false, status: "invalid", mxHost: null };
  }
  const cacheKey = `${email.toLowerCase()}|${opts.smtpCheck === false ? "mx" : "smtp"}`;
  const cachedVerify = verifyCache.get(cacheKey);
  if (cachedVerify && Date.now() - cachedVerify.at < VERIFY_CACHE_TTL) {
    return cachedVerify.result;
  }
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) return { valid: false, status: "invalid", mxHost: null };

  const result = await verifyEmailAddressUncached(email, domain, opts);
  if (result.status !== "unverified") {
    if (verifyCache.size > 5_000) verifyCache.clear();
    verifyCache.set(cacheKey, { at: Date.now(), result });
  }
  return result;
}

async function verifyEmailAddressUncached(
  email: string,
  domain: string,
  opts: { smtpCheck?: boolean } = {},
): Promise<EmailVerifyResult> {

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
  const probe = await smtpProbeSafe(mx.host, email, bogus, 1_500);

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
  "crunchbase.com", "angel.co", "angellist.com", "wellfound.com", "signal.nfx.com",
  "youtube.com", "github.com", "medium.com", "substack.com",
  // Link-in-bio, social, community and no-code hosts: never a firm website.
  "vk.com", "vk.ru", "ok.ru", "t.me", "telegram.me", "linktr.ee", "about.me",
  "f6s.com", "gust.com", "openvc.app", "threads.net", "reddit.com",
  "pinterest.com", "tumblr.com", "behance.net", "dribbble.com",
  "wordpress.com", "blogspot.com", "wixsite.com", "sites.google.com", "notion.site",
];

export function emailMatchesPersonName(
  email: string,
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): boolean {
  const local = (email.split("@")[0] || "").toLowerCase().replace(/[^a-z]/g, "");
  const f = cleanToken(firstName);
  const l = cleanToken(lastName);
  if (!local) return false;
  if (f.length >= 2 && local.includes(f)) return true;
  if (l.length >= 3 && local.includes(l)) return true;
  if (f && l && local.includes(`${f[0]}${l}`)) return true;
  return false;
}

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
  if (labelA.length >= 4 && labelA === labelB) return true;
  // Only explicit subdomain relations count (handled above). Arbitrary
  // substring containment caused false matches (e.g. pace-healthcare.com vs
  // alloy.health), so never accept it.
  return false;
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
  /** Only accept an email whose local part matches this person's name. */
  requireNameMatch?: boolean;
  /** Pages already fetched by the caller for this site — avoids refetching. */
  prefetchedPages?: Array<{ url: string; html: string | null }>;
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

  const prefetched = opts.prefetchedPages?.filter((p) => p.html) ?? [];
  const pages: Array<PromiseSettledResult<{ url: string; html: string | null }>> =
    prefetched.length > 0
      ? prefetched.map((p) => ({ status: "fulfilled" as const, value: p }))
      : await Promise.allSettled(
          Array.from(urlsToCheck).map(async (u) => ({ url: u, html: await fetchPage(u, 4500) })),
        );

  const candidates: Array<{ email: string; score: number; fromTeam: boolean }> = [];
  for (const res of pages) {
    if (res.status !== "fulfilled" || !res.value.html) continue;
    const isTeam = /\/(team|people|partners|leadership)/i.test(res.value.url);
    const emails = extractAllEmailsFromHtml(res.value.html);
    for (const email of emails) {
      const normalized = email.toLowerCase();
      if (!isContactableInvestorEmail(normalized, firmDomain, {
        rowKind: "person",
        firstName: first,
        lastName: last,
      })) continue;
      if (opts.requireNameMatch && !emailMatchesPersonName(normalized, opts.firstName, opts.lastName)) continue;
      candidates.push({
        email: normalized,
        score: scorePersonEmail(normalized, first, last, firmDomain),
        fromTeam: isTeam,
      });
    }
  }

  // Try remaining paths if nothing found yet (only when we had to fetch pages ourselves)
  if (candidates.length === 0 && prefetched.length === 0) {
    for (const p of INVESTOR_PATHS.slice(6)) {
      const html = await fetchPage(`${origin}${p}`, 3500);
      if (!html) continue;
      const emails = extractAllEmailsFromHtml(html);
      for (const email of emails) {
        const normalized = email.toLowerCase();
        if (!isContactableInvestorEmail(normalized, firmDomain, {
          rowKind: "person",
          firstName: first,
          lastName: last,
        })) continue;
        if (opts.requireNameMatch && !emailMatchesPersonName(normalized, opts.firstName, opts.lastName)) continue;
        candidates.push({
          email: normalized,
          score: scorePersonEmail(normalized, first, last, firmDomain),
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

      // If SMTP check is enabled, test patterns; when port 25 is blocked the
      // verifier falls back to MX verification (mx_verified), which still
      // confirms the domain genuinely accepts mail for a name-matched guess.
      if (opts.verifySmtp !== false) {
        for (const pEmail of patterns) {
          const check = await verifyEmailAddress(pEmail, { smtpCheck: true });
          if (check.valid) {
            return {
              email: pEmail,
              verified: true,
              source: "pattern_inferred",
              emailStatus: check.status,
            };
          }
        }
        return null;
      }

      return {
        email: patterns[0],
        verified: true,
        source: "pattern_inferred",
        emailStatus: "mx_verified",
      };
    }
  }

  return null;
}

export { fetchPage, extractAllEmailsFromHtml };
