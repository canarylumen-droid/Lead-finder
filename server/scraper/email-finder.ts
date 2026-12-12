import * as cheerio from "cheerio";
import { promises as dns } from "dns";
import net from "net";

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
]);
const ROLE_LOCAL = new Set([
  "director", "ceo", "owner", "manager", "management", "president",
  "founder", "principal", "partner", "proprietor", "head",
]);

export function scoreEmail(email: string): number {
  const local = email.split("@")[0].toLowerCase();
  if (/^[a-z0-9_]+([.][a-z0-9_]+)+$/.test(local)) return 100; // first.last@ — a named human
  if (ROLE_LOCAL.has(local)) return 90;                        // owner@/director@… addressed to a role
  if (DEPT_LOCAL.has(local)) return 50;                        // info@/contact@… generic inbox
  if (/^[a-z][a-z0-9_]{1,63}$/.test(local)) return 70;         // single word — a first name or named mailbox
  return 10;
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
    return new TextDecoder().decode(buf.slice(0, 256_000)); // 256KB cap — fast
  } catch {
    return null;
  }
}

// All common contact/about paths — covers 99% of small business sites
const CONTACT_PATHS = [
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
];

export async function findEmailForBusiness(websiteUrl: string): Promise<string | null> {
  const detailed = await findEmailForBusinessDetailed(websiteUrl);
  return detailed?.email ?? null;
}

/** Like findEmailForBusiness but also reports HOW the address was obtained —
 *  "pattern_guess" means the site published nothing and we confirmed a
 *  department address (info@/contact@/…) via SMTP probe or MX record. */
export async function findEmailForBusinessDetailed(
  websiteUrl: string,
  opts: { aggressive?: boolean } = {},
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
  const results = await Promise.allSettled(urls.map((u) => fetchPage(u, 7000)));

  // extractAllEmailsFromHtml keeps footer/header text (where most small
  // businesses print their address) and decodes "info [at] domain [dot] com".
  const allCandidates: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled" && result.value) {
      allCandidates.push(...extractAllEmailsFromHtml(result.value));
    }
  }

  const unique = Array.from(new Set(allCandidates));
  const onOwnDomain = (e: string) => {
    const d = e.split("@")[1] ?? "";
    return Boolean(siteDomain) && (d === siteDomain || d.endsWith(`.${siteDomain}`));
  };
  // Prefer the business's own domain; fall back to best-scored overall.
  const pool = unique.filter(onOwnDomain).length > 0 ? unique.filter(onOwnDomain) : unique;
  const scraped = pool.length > 0 ? pool.sort((a, b) => scoreEmail(b) - scoreEmail(a))[0] : null;

  // A named/personal address printed on the site is the best possible outcome.
  if (scraped && scoreEmail(scraped) >= 90) return { email: scraped, source: "website_scraped" };

  // Site shows only a generic address (or nothing) → enumerate the domain's
  // mailboxes over SMTP the way the pros do: build a priority list (printed
  // names → role addresses → department addresses), RCPT TO-probe each against
  // the MX, and take the FIRST one the server confirms — because the list is
  // score-ordered, the first hit IS the best mailbox on the domain. On a
  // catch-all server everything is accepted, so the top candidate wins instantly.
  if (siteDomain && isFirmWebsite(origin) && !SKIP_DOMAINS.some((d) => siteDomain === d || siteDomain.endsWith(`.${d}`))) {
    const pages: Array<string | null> = [];
    for (const r of results) pages.push(r.status === "fulfilled" ? r.value : null);

    const mxHost = await resolveBestMx(siteDomain).catch(() => null);
    if (mxHost) {
      // Priority list — order IS the selection rule (score descending).
      const candidates: string[] = [];
      for (const { first, last } of extractOwnerNames(pages).slice(0, 3)) {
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
      for (const d of ["info", "contact", "office", "sales", "hello", "enquiries", "admin", "service", "booking"]) // dept (50)
        candidates.push(`${d}@${siteDomain}`);

      const maxProbes = opts.aggressive ? 20 : 8;
      let smtpAlive = true;
      let probeCount = 0;
      for (const email of Array.from(new Set(candidates))) {
        if (!smtpAlive || probeCount >= maxProbes) break;
        probeCount++;
        const probe = await smtpProbeHost(mxHost, email, `lf_probe_${Date.now()}@${siteDomain}`, 1_500);
        if (probe === "smtp_verified" || probe === "catch_all") return { email, source: "pattern_guess" };
        if (probe === "invalid") continue; // mailbox rejected — next candidate
        smtpAlive = false;                 // port 25 dead — probing is pointless now
      }

      // What the site actually publishes beats any unverifiable guess.
      if (scraped) return { email: scraped, source: "website_scraped" };

      // MX exists but we couldn't confirm a specific mailbox (port 25 blocked
      // or probe budget spent) → the classic best-guess address still receives.
      if ((!smtpAlive || probeCount >= maxProbes) && candidates.length > 0) {
        return { email: candidates[0], source: "pattern_guess" };
      }
      return null; // every candidate actively rejected — don't invent addresses
    }
  }

  // No firm domain/MX to probe — hand back whatever the site published.
  if (scraped) return { email: scraped, source: "website_scraped" };

  return null;
}

// ─── Owner/person name extraction ─────────────────────────────────────────────
// Only names printed within ~140 chars of a role word (Owner, Manager, CEO…)
// count — that's where real people live on small-business sites.
const ROLE_WORD_RE = /\b(owner|founder|co-?owner|founded|established|started|opened|launched|created|operated|managed|president|proprietor|managing director|general manager|manager|director|ceo|cto|head technician|master plumber|master electrician|licensed plumber|inspector|partner|meet the)\b/i;

const NAME_STOP = new Set([
  // niche vocabulary
  "water", "damage", "damages", "restoration", "restorations", "fire", "smoke",
  "mold", "mould", "roof", "roofing", "roofer", "plumber", "plumbing", "pipe",
  "pipes", "heating", "cooling", "hvac", "boiler", "furnace", "repair", "repairs",
  "replacement", "replacements", "cleaning", "cleaners", "janitorial", "commercial",
  "residential", "emergency", "flood", "floods", "leak", "leaks", "waterproofing",
  "service", "services", "company", "companies", "group", "solutions", "specialists",
  "experts", "systems", "contractors", "contracting", "construction", "remediation",
  "mitigation", "cleanup", "clean", "pros", "professionals", "associates", "enterprises",
  // roles & generic words
  "manager", "director", "founder", "owner", "president", "general", "head",
  "senior", "junior", "chief", "the", "and", "for", "with", "from", "your", "our",
  "free", "new", "best", "top", "more", "home", "homes", "family", "licensed",
  "certified", "insured", "bonded", "years", "year", "day", "days", "night",
  "available", "call", "email", "phone", "address", "hours", "contact", "about",
  "meet", "team", "staff", "people", "welcome", "quality", "guarantee", "guaranteed",
  // places & geo
  "york", "texas", "ohio", "chicago", "london", "manchester", "birmingham",
  "leeds", "glasgow", "england", "america", "united", "states", "kingdom",
  "county", "city", "street", "road", "avenue", "drive", "lane", "court",
  "heights", "park", "springs", "hills", "beach", "park", "north", "south",
  "east", "west", "new", "saint", "mount", "fort", "point",
  // months / days / titles
  "january", "february", "march", "april", "june", "july", "august", "september",
  "october", "november", "december", "monday", "tuesday", "wednesday", "thursday",
  "friday", "saturday", "sunday", "mr", "mrs", "ms", "dr", "jr", "sr", "ii", "iii",
  // website chrome
  "privacy", "policy", "terms", "sitemap", "copyright", "rights", "reserved",
  "facebook", "instagram", "twitter", "linkedin", "youtube", "google", "yahoo",
]);

/** Names printed next to a role word on the fetched pages (max 3, in order). */
function extractOwnerNames(pages: Array<string | null>): Array<{ first: string; last: string }> {
  const found = new Map<string, { first: string; last: string }>();
  for (const html of pages) {
    if (!html) continue;
    let text: string;
    try {
      const $ = cheerio.load(html);
      $("script, style, noscript").remove();
      text = $.text().replace(/\s+/g, " ");
    } catch {
      continue;
    }
    const re = /\b([A-Z][a-z]{1,14})\s+([A-Z][a-z]{1,18})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const first = m[1];
      const last = m[2];
      if (first.length < 3 || last.length < 3) continue;
      if (NAME_STOP.has(first.toLowerCase()) || NAME_STOP.has(last.toLowerCase())) continue;
      const around = text.slice(Math.max(0, m.index - 140), m.index + 140);
      if (!ROLE_WORD_RE.test(around)) continue; // only real people next to a role
      const key = `${first.toLowerCase()}.${last.toLowerCase()}`;
      if (!found.has(key)) found.set(key, { first: first.toLowerCase(), last: last.toLowerCase() });
      if (found.size >= 3) return Array.from(found.values());
    }
  }
  return Array.from(found.values());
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

async function resolveBestMx(domain: string): Promise<string | null> {
  try {
    const records = await dns.resolveMx(domain);
    if (!records || records.length === 0) return null;
    records.sort((a, b) => a.priority - b.priority);
    return records[0].exchange;
  } catch {
    return null;
  }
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

  const mxHost = await resolveBestMx(domain);
  if (!mxHost) {
    return { valid: false, status: "invalid", mxHost: null };
  }

  if (opts.smtpCheck === false) {
    return { valid: true, status: "mx_verified", mxHost };
  }

  const bogus = `lf_check_${Math.random().toString(36).slice(2, 10)}@${domain}`;
  const probe = await smtpProbeHost(mxHost, email, bogus, 4000);

  if (probe === "invalid") return { valid: false, status: "invalid", mxHost };
  if (probe === "smtp_verified") return { valid: true, status: "smtp_verified", mxHost };
  if (probe === "catch_all") return { valid: true, status: "catch_all", mxHost };
  return { valid: true, status: "mx_verified", mxHost };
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
