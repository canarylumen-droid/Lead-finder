import * as cheerio from "cheerio";
import {
  classifyEmailType,
  discoverContactLinks,
  extractAllEmailsFromHtml,
  extractDomain,
  fetchPage,
  findEmailForBusinessDetailed,
  isFirmWebsite,
  isFreeMailDomain,
  isGenericEmail,
  isRelatedDomain,
  nameFromEmail,
  firstFromEmail,
  scoreEmail,
  emailTypeRank,
  CONTACT_PATHS,
  type EmailType,
} from "./email-finder.js";
import {
  extractPersonCandidatesFromHtml,
  type PersonCandidate,
} from "./person-extractor.js";

/**
 * People-first enrichment for a local business.
 *
 * One parallel crawl of the business website feeds every extractor:
 *  - the owner / founder / manager's real name + role (JSON-LD + prose)
 *  - a direct / mobile phone published on the site
 *  - founding year and years in business ("Est. 1998", "serving since 1998",
 *    "25+ years of experience", schema.org foundingDate)
 *  - the most personal email available (named mailbox first, role addresses
 *    next; department inboxes like info@ are never stored — they are returned
 *    separately as `genericEmail` for archival)
 */
export interface BusinessContactEnrichment {
  email: string | null;
  emailSource: "website_scraped" | "pattern_guess" | null;
  emailType: EmailType | null;
  /**
   * Non-person inbox found on the site (info@/support@… or owner@/manager@…)
   * — parked here for reference, never the main email.
   */
  genericEmail: string | null;
  contactName: string | null;
  contactRole: string | null;
  contactPhone: string | null;
  businessStarted: string | null;
  yearsInBusiness: number | null;
}

export interface EnrichBusinessOptions {
  businessName?: string | null;
  /** Business phone already captured from Google Maps — used to de-dupe. */
  businessPhone?: string | null;
  /** Allow SMTP/MX mailbox probing when the site publishes no personal email. */
  allowEmailGuess?: boolean;
}

// Keep this list small: every path adds one request per lead. These are where
// small businesses put owner names, founding dates and direct numbers. It is a
// superset of the email finder's CONTACT_PATHS so ONE crawl feeds every
// extractor (people, phone, age, email) instead of crawling the site twice.
const ENRICH_PATHS = Array.from(
  new Set([
    "/contact",
    "/contact-us",
    "/about",
    "/about-us",
    "/team",
    "/our-team",
    "/meet-the-team",
    "/our-story",
    ...CONTACT_PATHS,
  ]),
);

async function fetchEnrichmentPages(origin: string): Promise<Array<string | null>> {
  const fetchFor = async (base: string): Promise<Array<string | null>> => {
    const urls = [base, ...ENRICH_PATHS.map((path) => `${base}${path}`)];
    const results = await Promise.allSettled(urls.map((url) => fetchPage(url, 6500)));
    return results.map((result) => (result.status === "fulfilled" ? result.value : null));
  };

  let pages = await fetchFor(origin);
  if (!pages.some(Boolean)) {
    // Several hosts only answer on the www (or bare) variant.
    try {
      const url = new URL(origin);
      const host = url.hostname.startsWith("www.")
        ? url.hostname.slice(4)
        : `www.${url.hostname}`;
      pages = await fetchFor(`${url.protocol}//${host}`);
    } catch {
      // Keep the empty result.
    }
  }
  return pages;
}

function collectPeople(
  pages: Array<string | null>,
  businessName: string | null,
): PersonCandidate[] {
  const found = new Map<string, PersonCandidate>();

  for (const html of pages) {
    if (!html) continue;
    for (const candidate of extractPersonCandidatesFromHtml(html, { businessName, limit: 10 })) {
      const key = candidate.name.toLowerCase();
      const existing = found.get(key);
      if (!existing || candidate.score > existing.score) {
        found.set(key, candidate);
      }
    }
  }

  return Array.from(found.values())
    .sort((a, b) => b.score - a.score || b.name.length - a.name.length)
    .slice(0, 5);
}

function asStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function walkJson(
  value: unknown,
  visit: (node: Record<string, unknown>) => void,
): void {
  if (Array.isArray(value)) {
    for (const item of value) walkJson(item, visit);
    return;
  }
  if (!value || typeof value !== "object") return;

  const record = value as Record<string, unknown>;
  visit(record);
  for (const child of Object.values(record)) {
    if (child && typeof child === "object") walkJson(child, visit);
  }
}

function readJsonLd($: cheerio.CheerioAPI): unknown[] {
  const documents: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      documents.push(JSON.parse($(element).html() || "null"));
    } catch {
      // Invalid JSON-LD is common — ignore it.
    }
  });
  return documents;
}

// ─── Direct phone extraction ─────────────────────────────────────────────────

interface PhoneHit {
  phone: string;
  priority: number;
}

function cleanPhone(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;

  let value = raw
    .replace(/^tel:/i, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  value = value.replace(/\s*(?:ext\.?|extension|x)\s*\d{1,6}\s*$/i, "");
  value = value.replace(/[.;,]+$/g, "").trim();
  if (!value) return null;

  const digits = value.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (/^(?:18|19|20)\d{2}$/.test(digits)) return null; // bare year
  if (/^(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(value)) return null; // date
  if (/^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/.test(value)) return null; // year range
  if (new Set(digits).size <= 2) return null; // 111-111-1111
  return value;
}

function extractPhoneHits(html: string): PhoneHit[] {
  if (!html) return [];

  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(html);
  } catch {
    return [];
  }

  const hits: PhoneHit[] = [];

  // 1. tel: links are explicit and usually the most direct number on the site.
  $('a[href^="tel:"], a[href^="TEL:"]').each((_, element) => {
    const href = $(element).attr("href") || "";
    let raw = href.replace(/^tel:/i, "").split("?")[0];
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Keep the raw value.
    }
    const phone = cleanPhone(raw);
    if (!phone) return;

    const context = `${$(element).text()} ${$(element).parent().text()}`.toLowerCase();
    hits.push({
      phone,
      priority: /mobile|cell|direct|whatsapp/.test(context) ? 120 : 100,
    });
  });

  // 2. JSON-LD telephone fields.
  for (const document of readJsonLd($)) {
    walkJson(document, (node) => {
      for (const phone of asStrings(node.telephone)) {
        const cleaned = cleanPhone(phone);
        if (cleaned) hits.push({ phone: cleaned, priority: 90 });
      }
      const contactPoint = node.contactPoint;
      if (!contactPoint) return;
      const points = Array.isArray(contactPoint) ? contactPoint : [contactPoint];
      for (const point of points) {
        if (!point || typeof point !== "object") continue;
        for (const phone of asStrings((point as Record<string, unknown>).telephone)) {
          const cleaned = cleanPhone(phone);
          if (cleaned) hits.push({ phone: cleaned, priority: 95 });
        }
      }
    });
  }

  // 3. Visible text — phones printed in headers/footers/bios.
  $("script, style, noscript, svg, iframe").remove();
  const text = $.text().replace(/\u00a0/g, " ");
  const phoneRe =
    /(?<![\d+])(?:\+?\d{1,3}[\s.\-]?)?(?:\(\d{2,4}\)[\s.\-]?|\d{2,4}[\s.\-])\d{3,4}[\s.\-]?\d{3,4}(?!\d)/g;

  let match: RegExpExecArray | null;
  while ((match = phoneRe.exec(text))) {
    const phone = cleanPhone(match[0]);
    if (!phone) continue;

    const before = text.slice(Math.max(0, match.index - 36), match.index).toLowerCase();
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 24).toLowerCase();
    const context = `${before} ${after}`;
    if (/\b(?:since|years?|est|established|founded|age|copyright|©|price|\$)\b/i.test(context)) continue;

    hits.push({
      phone,
      priority: /mobile|cell|direct|whatsapp/.test(context) ? 80 : 60,
    });
  }

  return hits;
}

function phoneDigits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

function samePhone(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  // Match local numbers with/without country code (>= 10 digits).
  if (a.length >= 10 && b.length >= 10) {
    return a.slice(-10) === b.slice(-10);
  }
  return false;
}

function chooseContactPhone(
  pages: Array<string | null>,
  businessPhone: string | null,
): string | null {
  const hits: PhoneHit[] = [];
  for (const html of pages) {
    if (html) hits.push(...extractPhoneHits(html));
  }
  if (hits.length === 0) return null;

  const businessDigits = phoneDigits(businessPhone);
  hits.sort((a, b) => b.priority - a.priority);

  const seen = new Set<string>();
  for (const hit of hits) {
    const digits = phoneDigits(hit.phone);
    if (digits.length < 7 || seen.has(digits)) continue;
    seen.add(digits);
    if (samePhone(digits, businessDigits)) continue;
    return hit.phone;
  }
  return null;
}

// ─── Founding year / years in business ───────────────────────────────────────

interface BusinessAge {
  started: string | null;
  years: number | null;
  confidence: number;
}

function parseYear(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string") {
    const match = value.match(/(?:18|19|20)\d{2}/);
    if (match) return parseInt(match[0], 10);
  }
  return null;
}

const YEAR_PATTERNS: Array<[RegExp, number]> = [
  [
    /\b(?:founded|established|est\.?|opened|started|created|incorporated|in business since|family[- ]owned(?:\s+and\s+operated)?\s+since)\s*(?:in|since|back in)?\s*[:\-]?\s*((?:18|19|20)\d{2})\b/i,
    95,
  ],
  [
    /\b(?:serving|helping|proudly serving|trusted by|operating)\b[^.!?\n]{0,60}?\bsince\s+((?:18|19|20)\d{2})\b/i,
    85,
  ],
  [/\bsince\s+((?:18|19|20)\d{2})\b/i, 70],
  [/\b((?:18|19|20)\d{2})\s*[-–—]\s*(?:present|today|now)\b/i, 75],
];

const YEARS_PATTERNS: Array<[RegExp, number]> = [
  [
    /\b(?:over|more than|nearly|almost|proudly)?\s*(\d{1,3})\+?\s*(?:years?|yrs?)\s*(?:of\s+)?(?:experience|in business|in the (?:industry|trade)|serving)\b/i,
    80,
  ],
  [
    /\b(?:serving|helping|trusted|operating|in business)\b[^.!?\n]{0,50}?\b(?:for\s+)?(?:over\s+)?(\d{1,3})\+?\s*(?:years?|yrs?)\b/i,
    70,
  ],
  [
    /\b(\d{1,3})\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|in business)/i,
    75,
  ],
  [
    /\b(?:established|founded|operating|serving)\b[^.!?\n]{0,30}?\b(\d{1,3})\s+years?\b/i,
    60,
  ],
];

function extractBusinessAge(pages: Array<string | null>): { started: string | null; years: number | null } {
  const currentYear = new Date().getFullYear();
  let best: BusinessAge = { started: null, years: null, confidence: 0 };

  const considerYear = (year: number, confidence: number): void => {
    if (year < 1800 || year > currentYear) return;
    if (confidence < best.confidence) return;
    if (
      confidence === best.confidence &&
      best.started &&
      year >= parseInt(best.started, 10)
    ) {
      return;
    }
    best = {
      started: String(year),
      years: Math.max(0, currentYear - year),
      confidence,
    };
  };

  const considerYears = (years: number, confidence: number): void => {
    if (years < 1 || years > 100) return;
    if (confidence < best.confidence) return;
    if (
      confidence === best.confidence &&
      best.years !== null &&
      years <= best.years
    ) {
      return;
    }
    best = {
      started: String(currentYear - years),
      years,
      confidence,
    };
  };

  for (const html of pages) {
    if (!html) continue;

    let $: cheerio.CheerioAPI;
    try {
      $ = cheerio.load(html);
    } catch {
      continue;
    }

    for (const document of readJsonLd($)) {
      walkJson(document, (node) => {
        for (const key of ["foundingDate", "foundingYear", "dateFounded", "foundingdate"]) {
          const year = parseYear(node[key]);
          if (year) considerYear(year, 100);
        }
      });
    }

    $("script, style, noscript, svg, iframe").remove();
    const text = $.text().replace(/\u00a0/g, " ").replace(/\s+/g, " ");

    for (const [pattern, confidence] of YEAR_PATTERNS) {
      const match = pattern.exec(text);
      if (!match) continue;
      const year = parseYear(match[1]);
      if (!year) continue;

      const around = text
        .slice(Math.max(0, match.index - 40), match.index + match[0].length + 40)
        .toLowerCase();
      if (/copyright|©|privacy|terms|last updated|all rights/.test(around) && confidence < 90) {
        continue;
      }
      considerYear(year, confidence);
    }

    for (const [pattern, confidence] of YEARS_PATTERNS) {
      const match = pattern.exec(text);
      if (!match) continue;
      const years = parseInt(match[1], 10);
      if (Number.isFinite(years)) considerYears(years, confidence);
    }
  }

  return { started: best.started, years: best.years };
}

// ─── Email selection (personal first) ────────────────────────────────────────

function emailNameBonus(
  email: string,
  people: PersonCandidate[],
): number {
  const local = (email.split("@")[0] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const person of people.slice(0, 4)) {
    const first = person.firstName.toLowerCase().replace(/[^a-z0-9]/g, "");
    const last = person.lastName.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!first) continue;

    const patterns = last
      ? [`${first}${last}`, `${first}${last[0]}`, `${first[0]}${last}`, `${last[0]}${first}`, first]
      : [first];
    if (patterns.includes(local)) return 300;
    if (last && local.includes(first) && local.includes(last)) return 200;
    if (last && last.length >= 3 && local.includes(last)) return 80;
    if (local.includes(first)) return 40;
  }
  return 0;
}

function pickBestEmail(
  pages: Array<string | null>,
  domain: string | null,
  people: PersonCandidate[],
): { email: string; score: number } | null {
  const all = new Set<string>();
  for (const html of pages) {
    if (!html) continue;
    for (const email of extractAllEmailsFromHtml(html)) all.add(email);
  }
  if (all.size === 0) return null;

  const emails = Array.from(all);
  const ownDomain = emails.filter((email) =>
    isRelatedDomain(email.split("@")[1] ?? "", domain),
  );
  // Published free-mail inboxes are real business contacts; random third-party
  // domains (trade directories, template vendors) are not.
  const freeMail = emails.filter((email) => isFreeMailDomain(email.split("@")[1] ?? ""));
  const pool = [...ownDomain, ...freeMail];
  if (pool.length === 0) return null;

  const personArg = people[0]
    ? { first: people[0].firstName, last: people[0].lastName }
    : null;

  // personal > role > generic > department, then by score within the tier:
  // sales.team@ (looks like first.last, scores 100) must never outrank a
  // real named mailbox or displace john@ when it is the only human address.
  let best: { email: string; score: number; rank: number } | null = null;
  for (const email of pool) {
    const rank = emailTypeRank(email, personArg);
    const score = scoreEmail(email) + emailNameBonus(email, people);
    if (!best || rank > best.rank || (rank === best.rank && score > best.score)) {
      best = { email, score, rank };
    }
  }
  return best;
}

// ─── Public API ──────────────────────────────────────────────────────────────

export async function enrichBusinessContact(
  websiteUrl: string | null | undefined,
  opts: EnrichBusinessOptions = {},
): Promise<BusinessContactEnrichment | null> {
  if (!websiteUrl) return null;

  let base: URL;
  try {
    base = new URL(websiteUrl.startsWith("http") ? websiteUrl : `https://${websiteUrl}`);
  } catch {
    return null;
  }

  const origin = base.origin;
  if (!isFirmWebsite(origin)) return null;

  const pages = await fetchEnrichmentPages(origin);
  const domain = extractDomain(origin);

  let people = collectPeople(pages, opts.businessName ?? null);
  let bestEmail = pickBestEmail(pages, domain, people);

  // Non-standard "meet the owner" pages: follow the homepage's own
  // contact/about/team links when the fixed paths found no person/email.
  if ((people.length === 0 || !bestEmail) && pages[0]) {
    const extraLinks = discoverContactLinks(pages[0], origin, 5);
    if (extraLinks.length > 0) {
      const extra = await Promise.allSettled(extraLinks.map((url) => fetchPage(url, 6_500)));
      pages.push(...extra.map((result) => (result.status === "fulfilled" ? result.value : null)));
      people = collectPeople(pages, opts.businessName ?? null);
      bestEmail = pickBestEmail(pages, domain, people);
    }
  }

  const bestPerson = people[0] ?? null;
  const contactPhone = chooseContactPhone(pages, opts.businessPhone ?? null);
  const age = extractBusinessAge(pages);
  let emailSource: "website_scraped" | "pattern_guess" | null = bestEmail
    ? "website_scraped"
    : null;

  // If the site only publishes info@/contact@ (or a role mailbox like owner@),
  // use the existing SMTP/MX finder to probe for a named human's mailbox. When
  // a personal address is already published we never overwrite it with a guess.
  const currentType = bestEmail
    ? classifyEmailType(bestEmail.email, bestPerson ? { first: bestPerson.firstName, last: bestPerson.lastName } : null)
    : null;

  if (
    opts.allowEmailGuess !== false &&
    (!bestEmail || currentType === "department" || currentType === "generic" || currentType === "role")
  ) {
    const fallback = await findEmailForBusinessDetailed(origin, {
      aggressive: true,
      businessName: opts.businessName ?? null,
      prefetchedPages: pages,
    }).catch(() => null);

    if (fallback) {
      const fallbackScore = scoreEmail(fallback.email) + emailNameBonus(fallback.email, people);
      const personArg = people[0]
        ? { first: people[0].firstName, last: people[0].lastName }
        : null;
      const fallbackRank = emailTypeRank(fallback.email, personArg);
      const bestRank = bestEmail ? emailTypeRank(bestEmail.email, personArg) : -1;
      if (
        !bestEmail ||
        fallbackRank > bestRank ||
        (fallbackRank === bestRank && fallbackScore > bestEmail.score)
      ) {
        bestEmail = { email: fallback.email, score: fallbackScore };
        emailSource = fallback.source;
      }
    }
  }

  let email = bestEmail?.email ?? null;
  let emailType = email ? classifyEmailForPeople(email, people) : null;

  // Department AND role inboxes are never stored as a lead's email: park the
  // address (info@… or owner@…) in genericEmail so nothing is lost, and leave
  // `email` empty so the row keeps being re-hunted for a real name mailbox.
  let genericEmail: string | null = null;
  if (email && (emailType === "department" || emailType === "role")) {
    genericEmail = email;
    email = null;
    emailType = null;
    emailSource = null;
  }

  // A named mailbox often IS the owner: derive "John Smith" from
  // john.smith@… (or "James" from james@) when the page printed no person.
  let contactName: string | null = bestPerson?.name ?? null;
  if (!contactName && email && emailType === "personal") {
    contactName = nameFromEmail(email) ?? firstFromEmail(email);
  }

  if (!contactName && !contactPhone && !age.started && !email && !genericEmail) return null;

  return {
    email,
    emailSource,
    emailType,
    genericEmail,
    contactName,
    contactRole: bestPerson?.role ?? null,
    contactPhone,
    businessStarted: age.started,
    yearsInBusiness: age.years,
  };
}

/**
 * Classify against EVERY person found on the site, not only the top-ranked one.
 * A site can publish `jane@` while the best owner candidate is "John Smith";
 * that mailbox is still a real person's address and should say so.
 */
function classifyEmailForPeople(
  email: string,
  people: PersonCandidate[],
): EmailType {
  for (const person of people.slice(0, 6)) {
    const type = classifyEmailType(email, { first: person.firstName, last: person.lastName });
    if (type === "personal") return type;
  }
  return classifyEmailType(email, people[0] ? { first: people[0].firstName, last: people[0].lastName } : null);
}
