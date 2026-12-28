import { extractDomain, isContactableInvestorEmail, isPublicSectorDomain } from "./email-finder.js";
import { ALL_INVESTOR_TYPES } from "./investor-classifier.js";
import { isDirectoryHost } from "./directories.js";

// Hosts that are platforms / directories / newswires / tools / non-investors
// rather than investor firms. Rejecting them early saves whole crawls and keeps
// leads clean.
const BLOCKED_HOSTS = new Set([
  "vcdir.com",
  "startupmaphub.com",
  "roundfunded.com",
  "eqvista.com",
  "jamcopr.com",
  "waveup.com",
  "getleadwave.io",
  "leadwave.io",
  "bioxlist.com",
  "medtechinfo.net",
  "angellist.com",
  "angel.co",
  "startup.com",
  "datapile.co",
  // Explicit junk / non-investor organisations seen in earlier runs.
  "alloy.health",
  "pace-healthcare.com",
  "attainpartners.com",
  "wonderschool.com",
  "fastercapital.com",
  "medtechworld.com",
  "guiraudlaw.com",
  "dsa-bank.com",
  // Social / community / link-in-bio hosts that are never investor firms.
  "vk.com",
  "vk.ru",
  "ok.ru",
  "t.me",
  "linktr.ee",
  "about.me",
  "f6s.com",
  "gust.com",
  "openvc.app",
  "threads.net",
  "reddit.com",
  "pinterest.com",
  "tumblr.com",
  "behance.net",
  "dribbble.com",
  "wordpress.com",
  "blogspot.com",
  "wixsite.com",
  "notion.site",
]);

const BLOCKED_HOST_RE =
  /(newswire|prnewswire|prweb|businesswire|globenewswire|pressrelease|publicrelations|prfirm|pragency|lawfirm|attorneys?|accounting|cpa|bank(?:ing)?|childcare|preschool|school|university|college|nhs|medtechworld)/i;

// Host segment based rules: law / accounting / banking / education / care.
const BLOCKED_HOST_SEGMENT_RE =
  /(^|[-.])(law|lawyers?|legal|attorneys?|accounting|accountants?|cpa|bank|school|academy|childcare|preschool|university|college|nhs|clinic|hospital)([-.]|$)/i;

export function isBlockedInvestorHost(host: string | null | undefined): boolean {
  const h = (host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return true;
  if (/\.(gov|edu|mil)$/i.test(h)) return true;
  if (isPublicSectorDomain(h)) return true;
  if (isDirectoryHost(h)) return true;
  // Never treat social networks / video / code hosts as a firm website.
  if (/^(linkedin\.com|twitter\.com|x\.com|facebook\.com|instagram\.com|youtube\.com|tiktok\.com|crunchbase\.com|wellfound\.com|github\.com|medium\.com|substack\.com)$/i.test(h)) {
    return true;
  }
  if (BLOCKED_HOST_RE.test(h)) return true;
  if (BLOCKED_HOST_SEGMENT_RE.test(h)) return true;
  for (const d of BLOCKED_HOSTS) {
    if (h === d || h.endsWith(`.${d}`)) return true;
  }
  return false;
}

// Names that are page chrome, directories, PR firms, tools or event labels —
// never an investor firm or person. Includes explicit junk seen in real runs.
const JUNK_FIRM_NAME_RE =
  /\b(newswire|newswire\.com|pr agency|pr firm|public relations|press release|directory|vcdir|vc dir|startup map|map hub|round funded|datapile|eqvista|waveup|leadwave|bioxlist|medtech info|subscriptions?|privacy policy|terms of service|cookie policy|final event|event attendee|local leaders|chasing signatures|advisory council|digital health news|health news|techcrunch|news|guiraud law|guiraud|wonderschool|attain partners|fastercapital|faster capital|medtech world|dsa bank|alloy health|cooperation)\b/i;

const JUNK_PERSON_NAME_RE =
  /\b(privacy|policy|policies|terms|conditions|cookie|cookies|legal|accessibility|sitemap|disclaimer|copyright|rights|reserved|digital|subscriptions?|podcast|podcasts|episode|episodes|insider|premium|membership|final|event|attendee|attendees|local|leader|leaders|chasing|signature|signatures|advisory|council|councils|committee|committees|panel|panels|mentor|mentors|speaker|speakers|expert|experts|ambassador|ambassadors|fellow|fellows|scholar|scholars|academy|course|courses|bootcamp|training|workshop|workshops|agenda|schedule|registration|tickets?|sponsor|sponsors|exhibitor|exhibitors|investor|investors|contact|info|admin|team|support|sales|marketing|founder|founders|partner|partners|management|unknown|n\/a)\b/i;

export function isJunkFirmName(name: string | null | undefined): boolean {
  const n = (name || "").replace(/\s+/g, " ").trim();
  if (!n) return true;
  if (n.length < 2 || n.length > 90) return true;
  if (JUNK_FIRM_NAME_RE.test(n)) return true;
  if (/^(investor|investors|unknown|n\/a|none|null|undefined|contact|info|admin|team)$/i.test(n)) return true;
  // Generic page labels that are never a firm's actual name.
  if (/^(family offices?|real estate|realty|private equity|wealth(?:\s+management)?|asset management|investments?|capital|partners?|ventures?|holdings?|group|equity|advisory|consulting)$/i.test(n)) return true;
  // Page-title artefacts: "Welcome to …", possessives ("Sachin Khajuria's"),
  // or raw domains ("arrivatollc.com").
  if (/^welcome to\b/i.test(n)) return true;
  if (/(?:'|’)s$/i.test(n)) return true;
  if (/(?:^|\s)[a-z0-9][a-z0-9-]*\.(com|net|org|io|vc|co|ai|xyz|health|bio|fund|capital|ventures?|partners?|llc)\b/i.test(n)) {
    return true;
  }
  if (!/[a-z]/i.test(n)) return true;
  return false;
}

export function isJunkPersonName(name: string | null | undefined): boolean {
  const n = (name || "").replace(/\s+/g, " ").trim();
  if (!n) return true;
  if (n.length < 3 || n.length > 60) return true;
  if (JUNK_PERSON_NAME_RE.test(n)) return true;
  const tokens = n.replace(/^(dr|mr|mrs|ms|miss|prof|sir)\.?\s+/i, "").split(" ").filter(Boolean);
  // A real person name has at least a first and last name; both tokens of
  // meaningful length ("Mukta K" is rejected, "Li Wu" is accepted).
  if (tokens.length < 2 || tokens.length > 4) return true;
  if (!tokens.every((t) => /^[A-Za-z][A-Za-z'’.-]*$/.test(t) && t.replace(/[^A-Za-z]/g, "").length >= 2)) {
    return true;
  }
  return false;
}

// Strong non-investor business-model signals (PR/newswire, SaaS/tools,
// directories, fintech/banking, consulting/law/accounting, childcare/schools,
// government/economic-development bodies, events/media, online platforms).
const NON_INVESTOR_PATTERNS: RegExp[] = [
  /\b(newswire|press release distribution|press release writing|public relations (?:agency|firm)|pr agency|pr firm|media relations|branding agency|digital marketing agency|seo agency|lead generation (?:agency|platform|tool))\b/i,
  /\b(?:software|platform|saas|crm|tool|tools|dashboard|marketplace|directory|database|accelerator platform|online accelerator|startup program online)\s+(?:for|built for|designed for|to help)\s+(?:venture capital|vc|investors?|startups?|funds?)\b/i,
  /\b(?:venture capital|vc|investors?|startups?|funds?)\s+(?:software|platform|saas|crm|tools?|database|directory)\b/i,
  /\b(cap table|equity management|fund administration|fundraising software|investor database|investor directory|startup directory|startup database|startup map|list of investors|list of venture capital|find investors|find venture capital|business banking|corporate cards?|expense management|spend management|neobank|bookkeeping|payroll|registered agent|incorporation service|company formation|operating system for venture)\b/i,
  /\b(pitch deck (?:design|writing|builder|software|template|agency)|startup studio|venture studio|venture builder|online accelerator|incubator program|equity crowdfunding|crowdfunding platform)\b/i,
  /\b(chamber of commerce|trade association|industry association|economic development (?:agency|corporation|organization)|crown corporation|government of|provincial government|state government)\b/i,
  /\b(resume writing|career coaching|job board|staffing agency|recruiting agency|executive search|talent agency)\b/i,
  /\b(law firm|attorneys at law|legal services|accounting firm|certified public accountants?|tax advisory|management consulting|consulting firm|strategy consulting|executive coaching)\b/i,
  /\b(childcare|day care|daycare|preschool|early education|private school|boarding school|school management|student housing)\b/i,
  /\b(conference organizer|event organizer|trade show organizer|trade fair organizer|media company|publishing company|health news|tech news|news publication|newspaper|magazine publisher)\b/i,
  /\b(banking group|commercial bank|investment bank|private bank|credit union|insurance company|mortgage lender)\b/i,
  /\b(recruitment agency|recruiting agency|recruitment platform|recruiting platform|talent platform|freelance marketplace|outsourcing|it services|web development agency|app development agency)\b/i,
];

// News / media / editorial sites that merely talk about investors, funding or
// markets must never become investor leads (e.g. "24/7 Wall St.", AlleyWatch).
const NEWS_META_RE =
  /\b(news|headlines?|columnists?|commentary|editorial|magazine|newspaper|tribune|herald|gazette|newswire|press release|wall\s*st\.?|marketwatch|benzinga|seeking\s+alpha|motley\s+fool|stock market|stock picks?|equity investors?|funding report|daily\s+\w*\s*(?:news|report|digest|briefing)|tech news|business news|financial news|startup news|industry news|market data|top stories)\b/i;

const NEWS_HERO_RE =
  /\b(featured columnists?|latest headlines?|breaking news|stock market|market data|top stories|stock prices?|equity investors?|paid \$[\d,.]+|dividend rate)\b/i;

export function isNewsOrMediaSite(
  firmName: string | null | undefined,
  title: string | null | undefined,
  description: string | null | undefined,
  ogType: string | null | undefined,
  hero: string | null | undefined,
): boolean {
  if ((ogType || "").toLowerCase() === "article") return true;
  const meta = `${firmName || ""} ${title || ""} ${description || ""}`;
  if (NEWS_META_RE.test(meta)) return true;
  if (NEWS_HERO_RE.test(hero || "")) return true;
  return false;
}

export function explainNonInvestorBusiness(
  host: string | null | undefined,
  firmName: string | null | undefined,
  text: string | null | undefined,
): string | null {
  const h = (host || "").toLowerCase().replace(/^www\./, "");
  if (isBlockedInvestorHost(h)) return "blocked-host";
  const n = (firmName || "").replace(/\s+/g, " ").trim();
  if (isJunkFirmName(n)) return "junk-firm-name";
  const hay = `${n} ${(text || "").slice(0, 3500)}`;
  for (let i = 0; i < NON_INVESTOR_PATTERNS.length; i++) {
    const m = hay.match(NON_INVESTOR_PATTERNS[i]);
    if (m) return `pattern#${i}:${m[0].slice(0, 60)}`;
  }
  return null;
}

export function isNonInvestorBusiness(
  host: string | null | undefined,
  firmName: string | null | undefined,
  text: string | null | undefined,
): boolean {
  return explainNonInvestorBusiness(host, firmName, text) !== null;
}

// Synonyms used to decide whether a discovered firm is relevant to the
// requested niches (healthcare / medical imaging / etc.).
const NICHE_SYNONYMS: Array<{ test: RegExp; terms: string[] }> = [
  {
    test: /health|medical|medtech|life\s*science|biotech|pharma|clinical|patient/i,
    terms: [
      "healthcare", "health care", "healthcare", "health-tech", "healthtech",
      "health tech", "digital health", "medtech", "medical", "clinical",
      "patient", "hospital", "health system", "health plan", "life science",
      "life sciences", "biotech", "biotechnology", "pharma", "pharmaceutical",
      "therapeutics", "biological", "biology", "drug discovery", "medicine",
      "medicines", "precision medicine", "diagnostics", "diagnostic",
      "care delivery", "provider", "medical device", "medical devices",
      "healthcare services",
    ],
  },
  {
    test: /imaging|radiology|diagnostic/i,
    terms: [
      "medical imaging", "imaging", "radiology", "radiologist", "diagnostic imaging",
      "diagnostics", "mri", "ct scan", "ultrasound", "x-ray", "xray",
      "pathology", "image analysis", "medical image", "molecular imaging",
    ],
  },
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildNicheRelevanceRegex(niches: string[]): RegExp | null {
  const clean = niches.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return null;
  const terms = new Set<string>();
  for (const niche of clean) {
    terms.add(niche.toLowerCase());
    for (const token of niche.toLowerCase().split(/[^a-z0-9]+/)) {
      if (token.length >= 4) terms.add(token);
    }
    for (const syn of NICHE_SYNONYMS) {
      if (syn.test.test(niche)) syn.terms.forEach((t) => terms.add(t));
    }
  }
  // If the user asked for both healthcare and imaging, broaden the shared pool
  // so any healthcare / medical-imaging investor matches.
  const joined = clean.join(" ");
  for (const syn of NICHE_SYNONYMS) {
    if (syn.test.test(joined)) syn.terms.forEach((t) => terms.add(t));
  }
  if (terms.size === 0) return null;
  const sorted = Array.from(terms).sort((a, b) => b.length - a.length);
  return new RegExp(sorted.map(escapeRegex).join("|"), "i");
}

export function isNicheRelevant(
  text: string | null | undefined,
  niches: string[],
): boolean {
  const re = buildNicheRelevanceRegex(niches);
  if (!re) return true;
  return re.test(text || "");
}

export function isValidInvestorType(type: string | null | undefined): boolean {
  return Boolean(type && (ALL_INVESTOR_TYPES as readonly string[]).includes(type));
}

// Which classified labels are acceptable for each user-selected investor type.
// A "Micro VC" search should yield micro/seed/VC funds — not family offices,
// accelerators or growth-equity firms that merely mention "investing".
const COMPATIBLE_INVESTOR_TYPES: Record<string, string[]> = {
  "micro vc": ["Micro VC", "Seed Fund", "VC Firm"],
  "seed fund": ["Seed Fund", "Micro VC", "VC Firm"],
  "vc firm": ["VC Firm", "Seed Fund", "Micro VC", "Growth Equity", "Corporate VC"],
  "angel investor": ["Angel Investor", "Syndicate"],
  "family office": ["Family Office"],
  "accelerator": ["Accelerator"],
  "corporate vc": ["Corporate VC", "VC Firm"],
  "syndicate": ["Syndicate", "Angel Investor"],
  "growth equity": ["Growth Equity", "VC Firm", "Corporate VC"],
};

/**
 * Does a classified investor type fit what the user asked for?
 * Empty selection (or all types) accepts any valid type.
 */
export function isCompatibleInvestorType(
  actualType: string | null | undefined,
  selectedTypes: string[],
): boolean {
  const actual = (actualType || "").trim();
  if (!isValidInvestorType(actual)) return false;
  const selected = selectedTypes.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (selected.length === 0) return true;
  const actualLower = actual.toLowerCase();
  return selected.some((sel) => {
    if (sel === actualLower) return true;
    const allowed = COMPATIBLE_INVESTOR_TYPES[sel];
    return Boolean(allowed && allowed.some((a) => a.toLowerCase() === actualLower));
  });
}

function splitPersonName(name: string): { first: string; last: string } {
  const tokens = name
    .replace(/^(dr|mr|mrs|ms|miss|prof|sir)\.?\s+/i, "")
    .replace(/[^A-Za-z'’\- ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return { first: "", last: "" };
  return { first: tokens[0], last: tokens.length > 1 ? tokens[tokens.length - 1] : "" };
}

export { splitPersonName };

/**
 * Central safety net used by insertLeadRecord: reject obviously non-investor
 * leads, untyped "Investor" rows, junk domains/names and non-contactable emails
 * regardless of which source produced them. Firm rows must use a whitelisted
 * role/pitch inbox on their own domain; person rows must use a name-matched
 * address on the firm's domain.
 */
export function explainRejectedInvestorLead(data: {
  name?: string | null;
  firmName?: string | null;
  website?: string | null;
  email?: string | null;
  investorType?: string | null;
}): string | null {
  if (!isValidInvestorType(data.investorType)) return `invalid-type(${data.investorType ?? "null"})`;
  if (isJunkFirmName(data.firmName)) return "junk-firm-name";
  const name = (data.name || "").replace(/\s+/g, " ").trim();
  const firm = (data.firmName || "").replace(/\s+/g, " ").trim();
  if (!name) return "empty-name";
  const isFirmRow = name.toLowerCase() === firm.toLowerCase();
  if (!isFirmRow && isJunkPersonName(name)) return "junk-person-name";
  const host = data.website ? extractDomain(data.website) : null;
  if (host && isBlockedInvestorHost(host)) return "blocked-host";
  if (data.email) {
    const { first, last } = isFirmRow ? { first: "", last: "" } : splitPersonName(name);
    if (
      !isContactableInvestorEmail(data.email, host, {
        rowKind: isFirmRow ? "firm" : "person",
        firstName: first,
        lastName: last,
      })
    ) {
      return `uncontactable-email(${isFirmRow ? "firm" : "person"})`;
    }
  }
  return null;
}

export function isRejectedInvestorLead(data: {
  name?: string | null;
  firmName?: string | null;
  website?: string | null;
  email?: string | null;
  investorType?: string | null;
}): boolean {
  return explainRejectedInvestorLead(data) !== null;
}
