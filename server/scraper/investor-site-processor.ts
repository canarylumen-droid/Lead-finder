import pLimit from "p-limit";
import * as cheerio from "cheerio";
import {
  cancelledSessions,
  waitIfPaused,
  loadGlobalSeen,
  loadKnownLeadHosts,
  insertLeadRecord,
  finalizeSession,
  withTimeout,
  type SessionState,
} from "./shared-session.js";
import {
  fetchPage,
  extractAllEmailsFromHtml,
  findEmailForPerson,
  verifyEmailAddress,
  isFirmWebsite,
  discoverInvestorSubpages,
  extractDomain,
  isContactableInvestorEmail,
} from "./email-finder.js";
import { detectPitchFormForSite, type PitchFormResult } from "./pitch-detector.js";
import {
  extractMetadataFromPages,
  extractGeoFocusFromText,
  ALL_INVESTOR_TYPES,
  UNCLASSIFIED_LABEL,
} from "./investor-classifier.js";
import {
  isBlockedInvestorHost,
  isNonInvestorBusiness,
  isNewsOrMediaSite,
  isNicheRelevant,
  isJunkFirmName,
  isJunkPersonName,
  isValidInvestorType,
  isCompatibleInvestorType,
  buildNicheRelevanceRegex,
} from "./investor-quality.js";
import { enrichLeadWithAI } from "./ai-enricher.js";
import { collectSearchHits, searchPoolStatus, type SearchHit } from "./search-engines.js";
import {
  buildDirectoryQueries,
  directoryForHost,
  firmNameFromDirectoryResult,
} from "./directories.js";
import {
  cleanCities,
  deriveFirmName,
  extractHeroText,
  extractTeamMembers,
  looksLikeJunkPhrase,
  nicheQueryVariants,
  normalizeSiteUrl,
  rankMember,
  TEAM_LIKE_URL_RE,
  SKIP_DISCOVERY_HOSTS,
  type ParsedTeamMember,
} from "./investor-parsers.js";

export interface InvestorEngineConfig {
  sessionId: number;
  userId: number;
  sourceType: "web_investors" | "vc_websites";
  niches: string[];
  stages?: string[];
  investorTypes?: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  firmUrls?: string[];
  targetVolume: number;
  includeEmailPatterns: boolean;
  onlyWithPitchForm: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp: boolean;
  aiEnrich?: boolean;
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  sharedClaimedOrigins?: Set<string>;
  initialLeadsCount?: number;
  initialEmailCount?: number;
  finalize?: boolean;
}

type QueryMeta = { query: string; niche: string; city: string; country: string; kind?: "primary" | "list" | "dir" };
type SiteMeta = { niche: string; city: string; country: string };

const INVESTOR_SITE_KEYWORDS =
  /\b(venture capital|venture fund|ventures|seed fund|angel investor|angel group|angel syndicate|family office|solo gp|micro vc|early[- ]stage|pre[- ]seed|portfolio companies|founders|pitch us|submit (?:your )?deck|invest in|operator investor|startup investor|back founders)\b/i;

const INVESTOR_SIGNAL =
  /\b(venture capital|venture fund|venture firm|venture studio|seed fund|pre[- ]?seed|angel investor|angel syndicate|micro vc|family office|portfolio companies|we invest|we back|we fund|pitch us|submit (?:your )?deck|investment team|our investments|our portfolio|limited partners|general partner|managing partner|early[- ]stage)\b/i;

const ROLE_PREFERENCE_RE = /^(pitch|deals|invest|founders|submit|partner|hello|contact|info|team|office|enquiries)/i;

const roleMailbox = (e: string) =>
  /^(info|contact|hello|support|sales|admin|office|team|enquiries|inquiries|press|media|jobs|careers|ir|investorrelations|deals|pitch)@/i.test(e);
const personalishMailbox = (e: string) => !roleMailbox(e);

// Search results that are investor LIST pages (e.g. vclist.org/list/healthtech-micro-vcs,
// healthcareventurecapitalfund.com/healthcare-vc-firms, angelroster.com/investors/type/micro-vc-firms)
// are never leads themselves — but their outbound links point at dozens of real firms.
const INVESTOR_LIST_TITLE_RE =
  /\b(top|best|list of|directory|database|complete list|curated|roundup|\d+\s*\+?)\b[^|]{0,70}\b(vc|vcs|venture capital|venture firms?|micro vcs?|micro venture|angel investors?|investors?|funds?|firms?)\b/i;
const INVESTOR_LIST_PATH_RE =
  /\/(lists?|directory|directories|database|investors?|vc[-_]?firms?|venture[-_]?capital(?:[-_]?firms?)?|micro[-_]?vcs?|angel[-_]?(?:investors?|groups?|network)|healthcare[-_]?(?:vc|investors?|firms?)|funds?)(\/|$)/i;
const NON_LIST_PATH_RE =
  /\/(portfolio|team|about|about-us|contact|contact-us|companies|investment-team|people|partners|pitch|submit|apply|news|blog)(\/|$)/i;

// Search results outside the curated directories are often SEO list farms
// (papasearch.net, …) or random startup/podcast sites. Only mine outbound
// links from list pages we have validated as real investor lists.
const TRUSTED_LIST_PAGE_HOSTS = [
  "fundingwatcher.com",
  "healthcareventurecapitalfund.com",
  "angelspartners.com",
  "theinvestordatabase.com",
  "privateequitylist.com",
  "series.fund",
  "angelroster.com",
];

function isTrustedListHost(host: string): boolean {
  return TRUSTED_LIST_PAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

// Direct search hits must at least look like an investor/fund in their title
// or domain; snippets always echo the query keywords and are useless here.
const FUND_LIKE_TITLE_RE =
  /\b(ventures?|capital|partners?|vc|fund|funds|angels?|equity|accelerators?|incubators?|syndicate|family office|investments?|investors?|investing|micro\s*vc|seed)\b/i;
const FUND_LIKE_HOST_RE =
  /(venture|capital|partner|fund|angel|invest|equity|accelerator|incubator|syndicate)/i;

function isFundLikeSearchHit(host: string, title: string): boolean {
  if (FUND_LIKE_TITLE_RE.test(title)) return true;
  if (/(\.vc|\.fund|\.capital|\.ventures|\.health|\.bio)$/i.test(host)) return true;
  return FUND_LIKE_HOST_RE.test(host);
}

function looksLikeInvestorListPage(hit: SearchHit): boolean {
  try {
    const u = new URL(hit.href);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (directoryForHost(host)) return false;
    if (SKIP_DISCOVERY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return false;
    if (isBlockedInvestorHost(host)) return false;
    const path = u.pathname.toLowerCase().replace(/\/+$/, "") || "/";
    if (NON_LIST_PATH_RE.test(path)) return false;
    if (INVESTOR_LIST_PATH_RE.test(path)) return true;
    const title = `${hit.title} ${hit.snippet.slice(0, 120)}`;
    return INVESTOR_LIST_TITLE_RE.test(title);
  } catch {
    return false;
  }
}

const SITE_DEBUG = () => process.env.LEAD_DEBUG === "1";
function siteDebug(msg: string): void {
  if (SITE_DEBUG()) console.log(`[site-debug] ${msg}`);
}

// Curated list pages seeded at the start of a run (mined for firm websites).
// `test` keeps them scoped to runs whose niches/types they can plausibly serve.
// Checked & productive investor-table pages. Order matters: earlier entries are
// queued first when `maxDiscovered` is tight (specialised healthcare lists,
// then regional micro-VC directories, then general seeds).
const SEED_LIST_PAGES: Array<{ url: string; test: RegExp }> = [
  // ── Healthcare / medical specialist lists ─────────────────────────────────
  { url: "https://www.healthcareventurecapitalfund.com/healthcare-vc-firms/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://www.healthcareventurecapitalfund.com/digital-health-vc-firms/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://angelspartners.com/top-venture-capital-firms/healthcare", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/europe/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/asia/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/india/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/canada/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/united-kingdom/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/germany/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/dach/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/san-francisco-california/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/north-america/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/california-united-states/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/new-york-united-states/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/new-york-new-york/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/china-500a/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/health-care/south-korea/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/biotech/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/biotech/europe/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/biotech/north-america/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/medical-devices/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/medical-devices/europe/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/medical-devices/north-america/", test: /health|medical|imaging|biotech|medtech/i },
  { url: "https://fundingwatcher.com/investors/sector/wellness/", test: /health|medical|imaging|biotech|medtech/i },
  // ── Regional micro-VC directories ─────────────────────────────────────────
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/europe/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/asia/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/canada/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/israel/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/singapore/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/latin-america/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/australia/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/united-kingdom/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/india/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/nordics/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/dach/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/micro-vc-funds/north-america/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/stage/seed-investors/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/stage/seed-investors/north-america/", test: /micro|seed|vc firm|venture/i },
  { url: "https://fundingwatcher.com/investors/stage/seed-investors/europe/", test: /micro|seed|vc firm|venture/i },
  // ── General VC firm directories (regional) ────────────────────────────────
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/europe/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/asia/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/united-kingdom/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/canada/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/india/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/san-francisco-california/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/new-york-united-states/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/germany/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/dach/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/israel/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/singapore/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/australia/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/latin-america/", test: /micro|seed|vc firm|venture|capital/i },
  { url: "https://fundingwatcher.com/investors/venture-capital-firms/north-america/", test: /micro|seed|vc firm|venture|capital/i },
  // ── Angel lists ───────────────────────────────────────────────────────────
  { url: "https://fundingwatcher.com/investors/angel-groups/", test: /angel/i },
  { url: "https://fundingwatcher.com/investors/angel-investors/", test: /angel/i },
];

function interleave<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

function templatesFor(invType: string, _sector: string, sectorVariants: string[], city: string): string[] {
  const t = invType.toLowerCase();
  const loc = city ? `"${city}"` : "";
  let templates: string[];
  if (t.includes("angel")) {
    templates = [
      `"angel investor" "{sector}" "portfolio" "contact"`,
      `"angel investor" "{sector}" "investments" "about"`,
      `"angel group" "{sector}" "portfolio" "pitch"`,
      `"angel syndicate" "{sector}" "portfolio" "contact"`,
      `"solo angel" "{sector}" "investments" "contact"`,
      `"healthcare angel investor" "{sector}" "portfolio" "contact"`,
      `"angel network" "{sector}" "portfolio" "apply"`,
      `"super angel" "{sector}" "portfolio" "contact"`,
      `"angel investors" "{sector}" "portfolio" "team"`,
      `"angel investor" "{sector}" "startup" "email" "portfolio"`,
    ];
  } else if (t.includes("micro")) {
    templates = [
      `"micro VC" "{sector}" "portfolio" "pitch"`,
      `"micro VC" "{sector}" "team" "contact"`,
      `"micro venture fund" "{sector}" "portfolio" "team"`,
      `"micro venture capital" "{sector}" "portfolio" "contact"`,
      `"solo GP" "{sector}" "fund" "contact"`,
      `"solo venture capital" "{sector}" "portfolio" "team"`,
      `"first check fund" "{sector}" "portfolio" "team"`,
      `"first check VC" "{sector}" "portfolio" "pitch"`,
      `"nano fund" "{sector}" "portfolio" "contact"`,
      `"emerging manager" "{sector}" "fund" "portfolio"`,
    ];
  } else if (t.includes("seed")) {
    templates = [
      `"seed fund" "{sector}" "portfolio" "team"`,
      `"pre-seed fund" "{sector}" "portfolio" "contact"`,
      `"seed stage fund" "{sector}" "portfolio" "contact"`,
      `"first check fund" "{sector}" "portfolio" "team"`,
      `"early stage fund" "{sector}" "team" "portfolio"`,
      `"pre-seed and seed" "{sector}" "fund" "portfolio"`,
      `"seed stage investor" "{sector}" "portfolio" "contact"`,
      `"seed fund" "{sector}" "invest" "contact"`,
      `"micro VC" "{sector}" "portfolio" "pitch"`,
      `"seed round" "{sector}" "investors" "portfolio" "team"`,
    ];
  } else if (t.includes("corporate")) {
    templates = [
      `"corporate venture capital" "{sector}" "portfolio" "team"`,
      `"corporate VC" "{sector}" "apply" "contact"`,
      `"strategic venture arm" "{sector}" "startup investment"`,
      `"corporate venture" "{sector}" "portfolio" "pitch"`,
    ];
  } else if (t.includes("family")) {
    templates = [
      `"family office" "{sector}" "investments" "contact"`,
      `"family office" "{sector}" "venture capital" "portfolio"`,
      `"family investment office" "{sector}" "team"`,
      `"family office" "{sector}" "pitch" "portfolio"`,
    ];
  } else if (t.includes("accelerator")) {
    templates = [
      `"accelerator" "{sector}" "portfolio" "team"`,
      `"startup accelerator" "{sector}" "apply" "portfolio"`,
      `"accelerator program" "{sector}" "investors" "contact"`,
      `"incubator" "{sector}" "portfolio" "team"`,
    ];
  } else if (t.includes("syndicate")) {
    templates = [
      `"angel syndicate" "{sector}" "portfolio" "contact"`,
      `"investment syndicate" "{sector}" "portfolio" "team"`,
      `"venture syndicate" "{sector}" "invest" "contact"`,
      `"syndicate" "{sector}" "startups" "portfolio"`,
    ];
  } else if (t.includes("growth")) {
    templates = [
      `"growth equity" "{sector}" "portfolio" "team"`,
      `"growth equity firm" "{sector}" "portfolio" "contact"`,
      `"growth stage" "{sector}" "invest" "portfolio"`,
      `"late stage" "{sector}" "venture" "contact"`,
    ];
  } else {
    templates = [
      `"venture capital firm" "{sector}" "portfolio" "team"`,
      `"{sector}" "venture capital" "portfolio companies" "contact"`,
      `"{sector}" "VC firm" "we invest" "pitch us"`,
      `"{sector}" "venture capital" "investment team" "about"`,
      `"{sector}" "early stage venture capital" "portfolio" "team"`,
      `"{sector}" "venture capital" "portfolio" "contact" "partners"`,
      `"{sector}" "venture fund" "portfolio" "partners"`,
      `"{sector}" "VC" "portfolio companies" "contact"`,
      `"{sector}" "venture capital firm" "seed" "series A" "team"`,
      `"{sector}" "healthcare venture capital" "portfolio" "contact"`,
    ];
  }
  return templates.map((tpl, idx) => {
    const sectorTerm = sectorVariants[idx % sectorVariants.length];
    return `${tpl.replace(/\{sector\}/g, sectorTerm)} ${loc}`.replace(/\s+/g, " ").trim();
  });
}

function buildInvestorQueries(
  niches: string[],
  investorTypes: string[],
  cities: string[],
  cityCountryMap: Record<string, string>,
  limit: number,
): QueryMeta[] {
  const sectors = niches.length > 0 ? niches : ["healthcare", "technology"];
  const types = investorTypes.length > 0
    ? investorTypes
    : ["VC Firm", "Angel Investor", "Seed Fund"];
  const cityList = cleanCities(cities);
  const queries: QueryMeta[] = [];
  const seen = new Set<string>();
  const push = (query: string, niche: string, city: string) => {
    const q = query.replace(/\s+/g, " ").trim();
    if (!q || queries.length >= limit) return;
    const key = q.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push({
      query: q,
      niche,
      city: city || "Global",
      country: city ? (cityCountryMap[city] ?? "Global") : "Global",
    });
  };

  // Round-robin across types, sectors, templates and cities so the first wave
  // covers every selected investor type instead of spending all queries on one.
  for (const invType of types) {
    for (const sector of sectors) {
      const variants = nicheQueryVariants(sector);
      // Global queries first (not location-limited), then city-targeted ones.
      for (const city of cityList) {
        for (const q of templatesFor(invType, sector, variants, city)) {
          push(q, sector, city);
        }
      }
    }
  }
  return queries;
}

function buildExtraQueries(
  niches: string[],
  investorTypes: string[],
  qualifier: string,
  limit: number,
): QueryMeta[] {
  const sectors = niches.length > 0 ? niches : ["healthcare", "technology"];
  const types = investorTypes.length > 0 ? investorTypes : ["Angel Investor", "VC Firm"];
  const out: QueryMeta[] = [];
  const seen = new Set<string>();
  const push = (q: string, niche: string) => {
    const clean = q.replace(/\s+/g, " ").trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({ query: clean, niche, city: "Global", country: "Global" });
  };
  for (const sector of sectors) {
    const variants = nicheQueryVariants(sector);
    for (const type of types) {
      const t = type.toLowerCase();
      for (const v of variants.slice(0, 3)) {
        if (t.includes("angel")) {
          push(`"angel investor" "${v}" "${qualifier}" "portfolio" "contact"`, sector);
          push(`"startup angel" "${v}" "${qualifier}" "invested in"`, sector);
          push(`"operator angel investor" "${v}" "${qualifier}" "portfolio"`, sector);
        } else if (t.includes("micro")) {
          push(`"micro VC" "${v}" "${qualifier}" "portfolio"`, sector);
          push(`"solo GP" "${v}" "${qualifier}" "fund"`, sector);
          push(`"first check fund" "${v}" "${qualifier}" "team"`, sector);
        } else if (t.includes("seed")) {
          push(`"seed fund" "${v}" "${qualifier}" "portfolio"`, sector);
          push(`"pre-seed fund" "${v}" "${qualifier}" "contact"`, sector);
        } else {
          push(`"${type}" "${v}" "${qualifier}" "portfolio"`, sector);
          push(`"${type}" "${v}" "team" "${qualifier}" "contact"`, sector);
        }
        push(`"${v}" "investor" "${qualifier}" "portfolio" "${type}"`, sector);
      }
    }
  }
  return out;
}

/**
 * Queries that surface curated "top / list of" investor pages (fundingwatcher,
 * theinvestordatabase, angelspartners, privateequitylist, series.fund, …).
 * Those pages link out to dozens of firm websites, so they're the fastest
 * source of new firm origins.
 */
function buildListPageQueries(
  niches: string[],
  investorTypes: string[],
  limit: number,
): QueryMeta[] {
  const sectors = niches.length > 0 ? niches : ["healthcare", "technology"];
  const typeHint =
    investorTypes.length > 0 && investorTypes.every((t) => /angel/i.test(t))
      ? "angel investors"
      : "investors";
  const out: QueryMeta[] = [];
  const seen = new Set<string>();
  const push = (q: string, niche: string) => {
    const clean = q.replace(/\s+/g, " ").trim();
    const k = clean.toLowerCase();
    if (!clean || seen.has(k) || out.length >= limit) return;
    seen.add(k);
    out.push({ query: clean, niche, city: "Global", country: "Global", kind: "list" });
  };
  const templates: Array<(v: string) => string> = [
    (v) => `${v} ${typeHint} directory`,
    (v) => `${v} venture capital firms list`,
    (v) => `top ${v} venture capital firms`,
    (v) => `${v} startup ${typeHint} list`,
    (v) => `${v} micro vc list`,
    (v) => `${v} seed funds list`,
  ];
  const variantLists = sectors.map((sector) => ({ sector, variants: nicheQueryVariants(sector) }));
  const maxLen = Math.max(0, ...variantLists.map((v) => v.variants.length));
  let ti = 0;
  // Interleave sectors so every niche gets covered in the first queries.
  for (let vi = 0; vi < maxLen; vi++) {
    for (const { sector, variants } of variantLists) {
      const v = variants[vi];
      if (!v) continue;
      push(templates[ti % templates.length](v), sector);
      ti++;
      push(templates[ti % templates.length](v), sector);
      ti++;
    }
  }
  return out;
}

export async function runInvestorSiteEngine(config: InvestorEngineConfig): Promise<void> {
  const {
    sessionId, userId, targetVolume, includeEmailPatterns,
    onlyWithPitchForm, verifySmtp, niches, cities, cityCountryMap,
  } = config;
  const sourceType = config.sourceType;
  const stages = config.stages ?? [];
  const investorTypes = config.investorTypes ?? [];
  const firmUrls = config.firmUrls ?? [];

  const state: SessionState = config.sharedState ?? {
    leadsCount: config.initialLeadsCount ?? 0,
    emailCount: config.initialEmailCount ?? 0,
    startTime: Date.now(),
  };
  const globalSeen = config.sharedGlobalSeen ?? await loadGlobalSeen(userId);
  const shouldFinalize = config.finalize !== false;
  const claimedOrigins = config.sharedClaimedOrigins ?? new Set<string>();
  const selectedTypes = investorTypes.filter(Boolean);
  const strictTypes = selectedTypes.length > 0 && selectedTypes.length < ALL_INVESTOR_TYPES.length;
  // "Angel mode" only when the user asked EXCLUSIVELY for angels. Picking
  // Angel + VC Firm must not throw away every VC firm / role mailbox.
  const isAngelMode = selectedTypes.length > 0 && selectedTypes.every((t) => /angel/i.test(t));

  const siteLimit = pLimit(Math.max(48, Number(process.env.SITE_CONCURRENCY || 80)));
  const queryLimit = pLimit(Math.max(12, Number(process.env.QUERY_CONCURRENCY || 20)));
  // Queue depth scales with the target: a 20-lead run doesn't need 900 sites
  // queued up front (most generic list-page links are low-yield). If the queue
  // drains without hitting the target, the qualifier loop raises the cap.
  let maxDiscovered = Math.max(600, targetVolume * 20);
  const MAX_PENDING_FIRM_NAMES = Math.max(160, targetVolume * 4);
  const MAX_RESOLVED_FIRM_NAMES = Math.max(140, targetVolume * 4);
  const nicheListRe = buildNicheRelevanceRegex(niches);

  const stopNow = () => cancelledSessions.has(sessionId) || state.leadsCount >= targetVolume;
  const fastDuplicates = process.env.FAST_DUPLICATES === "1";

  const targetOrigins = new Map<string, SiteMeta>();
  const explicitOrigins = new Set<string>();
  const knownHosts = process.env.SKIP_KNOWN_SITES === "1"
    ? await loadKnownLeadHosts(userId)
    : new Set<string>();
  const processedOrigins = new Set<string>();
  const queuedOrigins = new Set<string>();
  const discoveredOrigins = new Set<string>();
  // Host-level dedupe: the same firm often arrives as http/https or www/non-www
  // variants from different list pages and search hits. Process each domain once.
  const seenHosts = new Set<string>(knownHosts);
  const processPromises: Promise<void>[] = [];
  const miningPromises: Promise<void>[] = [];
  const minedDirPages = new Set<string>();
  const minedListPages = new Set<string>();
  const pendingFirmNames = new Map<string, { name: string; meta: SiteMeta }>();
  const resolvedFirmNames = new Set<string>();
  const capReached = () => discoveredOrigins.size >= maxDiscovered;

  const stageStr = stages.length > 0 ? stages.join(", ") : null;
  const sectorStr = niches.length > 0 ? niches.join(", ") : null;
  const defaultNiche = niches[0] || "VC Firm";
  const defaultCity = cities[0] || "Global";
  const defaultCountry = cities[0] ? (cityCountryMap[cities[0]] ?? "Global") : "Global";

  for (const raw of firmUrls) {
    const norm = normalizeSiteUrl(raw);
    if (norm) {
      targetOrigins.set(norm, { niche: defaultNiche, city: defaultCity, country: defaultCountry });
      explicitOrigins.add(norm);
    }
  }

  const stats = {
    processed: 0, homeFail: 0, junk: 0, notRelevant: 0, typeRejected: 0,
    noEmail: 0, verifyFail: 0, saved: 0, queries: 0, searchHits: 0,
  };
  let lastLogged = 0;
  const logStats = () => {
    console.log(
      `[${sourceType}] session=${sessionId} stats processed=${stats.processed} homeFail=${stats.homeFail} junk=${stats.junk} notRelevant=${stats.notRelevant} typeRejected=${stats.typeRejected} noEmail=${stats.noEmail} verifyFail=${stats.verifyFail} saved=${stats.saved} queries=${stats.queries} discovered=${discoveredOrigins.size} leads=${state.leadsCount}/${targetVolume}`,
    );
  };
  const maybeLogStats = () => {
    if (stats.processed - lastLogged >= 50) {
      lastLogged = stats.processed;
      logStats();
    }
  };

  const processOneSite = async (origin: string, meta: SiteMeta) => {
    const siteDomain = extractDomain(origin);
    if (!siteDomain || isBlockedInvestorHost(siteDomain)) {
      stats.junk++;
      siteDebug(`${origin} | junk blocked-host`);
      return;
    }

    // Fetch the homepage first: dead/parked domains cost ONE timeout only.
    const homeHtml = await fetchPage(origin, 9000);
    stats.processed++;
    if (!homeHtml) {
      stats.homeFail++;
      siteDebug(`${origin} | homeFail`);
      return;
    }
    if (stopNow()) return;

    if (homeHtml) {
      const $home = cheerio.load(homeHtml);
      const firmName = deriveFirmName($home, origin);
      if (looksLikeJunkPhrase(firmName) || isJunkFirmName(firmName)) {
        stats.junk++;
        siteDebug(`${origin} | junk firmName="${firmName}"`);
        return;
      }
      const homeMeta = extractHeroText($home);
      if (isNewsOrMediaSite(firmName, homeMeta.title, homeMeta.description, homeMeta.ogType, homeMeta.hero)) {
        stats.junk++;
        siteDebug(`${origin} | junk news/media firmName="${firmName}" title="${homeMeta.title.slice(0, 80)}"`);
        return;
      }
      const isExplicit = explicitOrigins.has(origin);
      // Homepage gate (discovered sites only): reject junk / non-investor sites
      // after ONE fetch instead of spending 4-5 extra subpage requests on them.
      if (!isExplicit) {
        if (
          isNonInvestorBusiness(
            siteDomain,
            firmName,
            `${firmName} ${homeMeta.description} ${homeMeta.hero.slice(0, 900)}`,
          )
        ) {
          stats.junk++;
          siteDebug(`${origin} | junk non-investor(home) firmName="${firmName}"`);
          return;
        }
        const $body = cheerio.load(homeHtml);
        $body("script, style, noscript, svg").remove();
        const homeBody = $body("body").text().replace(/\s+/g, " ").trim().slice(0, 3500);
        const homeText = `${firmName} ${homeMeta.title} ${homeMeta.description} ${homeMeta.hero} ${homeBody}`;
        const earlyMeta = extractMetadataFromPages([{ url: origin, html: homeHtml }], origin, {
          candidates: [...ALL_INVESTOR_TYPES],
          firmName,
        });
        const hasInvestorSignal = earlyMeta.classified || INVESTOR_SIGNAL.test(homeText);
        if (!hasInvestorSignal) {
          stats.notRelevant++;
          siteDebug(`${origin} | gate(home) no investor signal firmName="${firmName}"`);
          return;
        }
      }
      const description = homeMeta.description || null;

      // Only the handful of highest-value same-origin pages (team/about/contact/pitch).
      const subpageUrls = discoverInvestorSubpages(homeHtml, origin, 4);
      const fetchedPages = await Promise.allSettled(
        subpageUrls.map(async (u) => ({ url: u, html: await fetchPage(u, 8000) })),
      );
      const pages: Array<{ url: string; html: string | null }> = [{ url: origin, html: homeHtml }];

      const allMembers: ParsedTeamMember[] = [];
      const roleEmails = new Set<string>();
      const collectPage = (url: string, html: string | null) => {
        if (!html) return;
        const $ = cheerio.load(html);
        for (const e of extractAllEmailsFromHtml(html)) {
          const normalized = e.toLowerCase();
          if (isContactableInvestorEmail(normalized, siteDomain, { rowKind: "firm" })) {
            roleEmails.add(normalized);
          }
        }
        if (url === origin || TEAM_LIKE_URL_RE.test(url)) {
          allMembers.push(...extractTeamMembers($));
        }
      };
      collectPage(origin, homeHtml);
      for (const res of fetchedPages) {
        if (res.status !== "fulfilled") continue;
        pages.push(res.value);
        collectPage(res.value.url, res.value.html);
      }
      if (stopNow()) return;

      const pitchInfo: PitchFormResult = await detectPitchFormForSite(origin, pages, {
        probeMissing: onlyWithPitchForm,
      });
      if (onlyWithPitchForm && !pitchInfo.hasPitchForm) {
        stats.notRelevant++;
        return;
      }

      // Classify against the full rule set so a site that calls itself a "seed
      // fund" or "venture capital firm" is recognised even when the user's query
      // filter was "Micro VC" — the lead keeps its actual classified type.
      const ruleMeta = extractMetadataFromPages(pages, origin, {
        investorType: selectedTypes[0] || (isAngelMode ? "Angel Investor" : "VC Firm"),
        stages: stageStr,
        sectors: sectorStr,
        candidates: [...ALL_INVESTOR_TYPES],
        firmName,
      });

      const combinedSiteText = `${firmName} ${ruleMeta.summaryText || ""}`;
      const nonInvestor = isNonInvestorBusiness(
        siteDomain,
        firmName,
        `${firmName} ${homeMeta.description} ${homeMeta.hero.slice(0, 700)}`,
      );
      if (nonInvestor) {
        stats.junk++;
        siteDebug(`${origin} | junk non-investor firmName="${firmName}"`);
        return;
      }
      if (!isExplicit && !isNicheRelevant(combinedSiteText, niches)) {
        stats.notRelevant++;
        siteDebug(`${origin} | notRelevant(niche) firmName="${firmName}" classified=${ruleMeta.classified} type=${ruleMeta.investorType}`);
        return;
      }

      // Relevance gate for discovered sites: news/blog/random sites that merely
      // mention "invest" must never become investor leads.
      if (!isExplicit) {
        const hasInvestorEmail = Array.from(roleEmails).some((e) => ROLE_PREFERENCE_RE.test(e));
        const relevant =
          ruleMeta.classified ||
          (INVESTOR_SITE_KEYWORDS.test(combinedSiteText) &&
            (pitchInfo.hasPitchForm || allMembers.length > 0 || hasInvestorEmail || INVESTOR_SIGNAL.test(combinedSiteText)));
        if (!relevant) {
          stats.notRelevant++;
          siteDebug(`${origin} | notRelevant(investor-signal) firmName="${firmName}"`);
          return;
        }
      }

      const geoFocus = extractGeoFocusFromText(ruleMeta.summaryText);
      if (config.onlyGlobalFounders && geoFocus === "regional") return;

      // Typed leads only: every lead must carry a real classified investor type.
      // Angel-only runs stay strict (must classify as an angel-type investor);
      // other selections accept any valid classified type (Micro VC / Seed Fund
      // / VC Firm …) and keep the classifier's actual label.
      const gotType = ruleMeta.investorType || "";
      const gotLower = gotType.toLowerCase();
      if (isAngelMode) {
        const angelLike = Boolean(ruleMeta.classified) && /angel|individual|operator/i.test(gotLower);
        if (!angelLike) {
          stats.typeRejected++;
          siteDebug(`${origin} | typeRejected(angel) firmName="${firmName}" got=${gotType} classified=${ruleMeta.classified}`);
          return;
        }
        if (!/angel/i.test(gotType)) ruleMeta.investorType = "Angel Investor";
      } else if (strictTypes) {
        if (
          !ruleMeta.classified ||
          !isValidInvestorType(gotType) ||
          gotType === UNCLASSIFIED_LABEL ||
          !isCompatibleInvestorType(gotType, selectedTypes)
        ) {
          stats.typeRejected++;
          siteDebug(`${origin} | typeRejected firmName="${firmName}" got=${gotType} classified=${ruleMeta.classified} selected=${selectedTypes.join(",")}`);
          return;
        }
      } else if (!ruleMeta.classified) {
        ruleMeta.investorType = selectedTypes[0] || "VC Firm";
      }
      if (!isValidInvestorType(ruleMeta.investorType) || ruleMeta.investorType === UNCLASSIFIED_LABEL) {
        const fallback = selectedTypes.find((t) => isValidInvestorType(t)) || (isAngelMode ? "Angel Investor" : "VC Firm");
        ruleMeta.investorType = fallback;
        if (strictTypes && !isAngelMode) {
          stats.typeRejected++;
          return;
        }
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
      const rankedMembers = Array.from(uniqueMembers.values()).sort((a, b) => rankMember(b) - rankMember(a));
      const allRoleEmails = Array.from(roleEmails);

      const memberBase = (m: ParsedTeamMember) => ({
        sessionId,
        userId,
        sourceType,
        niche: meta.niche,
        city: meta.city,
        country: meta.country,
        name: m.name,
        phone: ruleMeta.phone,
        website: origin,
        rating: null,
        reviewsCount: null,
        address: firmName,
        mapsUrl: null,
        pitchFormUrl: pitchInfo.pitchFormUrl,
        hasPitchForm: pitchInfo.hasPitchForm ? 1 : 0,
        roleTitle: m.roleTitle || "Partner / Team",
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
        bio: description,
      });

      const applyAi = async (m: ParsedTeamMember, base: ReturnType<typeof memberBase>) => {
        if (!(config.aiEnrich && description)) return base;
        const aiFields = await enrichLeadWithAI({
          name: m.name,
          headline: `${m.roleTitle ?? "Investor"} at ${firmName}`,
          firmName,
          bio: description,
          sourceType,
        });
        return {
          ...base,
          roleTitle: aiFields?.roleTitle || base.roleTitle,
          firmName: aiFields?.firmName || base.firmName,
          investorType: aiFields?.investorType || base.investorType,
          stages: aiFields?.stages || base.stages,
          sectors: aiFields?.sectors || base.sectors,
          bio: aiFields?.summary || base.bio,
        };
      };

      // 1) A team member whose personal mailbox is printed on the site.
      const memberCap = fastDuplicates ? 20 : 6;
      for (const m of rankedMembers.slice(0, memberCap)) {
        if (!m.email) continue;
        const email = m.email.toLowerCase();
        if (!isContactableInvestorEmail(email, siteDomain, {
          rowKind: "person",
          firstName: m.firstName,
          lastName: m.lastName,
        })) continue;
        if (isAngelMode && !personalishMailbox(email)) continue;
        if (isJunkPersonName(m.name)) continue;
        if (stopNow()) return;
        const check = await verifyEmailAddress(email, { smtpCheck: verifySmtp });
        if (!check.valid) continue;
        const payload = await applyAi(m, memberBase(m));
        const inserted = await insertLeadRecord(
          {
            ...payload,
            email,
            emailVerified: 1,
            emailSource: "team_page",
            emailStatus: check.status,
          },
          sessionId,
          state,
          globalSeen,
        );
        if (inserted != null) {
          stats.saved++;
          if (!fastDuplicates) return; // normal mode: one contact row per firm
          continue; // fast mode: save every verified team member
        }
        siteDebug(`${origin} | insert-rejected person-direct name=${m.name} firmName="${firmName}" email=${email} type=${ruleMeta.investorType}`);
      }

      // 2) Infer the best-ranked partner's mailbox on the firm domain (MX verified).
      if (includeEmailPatterns && rankedMembers.length > 0) {
        const candidatesForPattern = rankedMembers.filter(
          (cand) =>
            !isJunkPersonName(cand.name) &&
            !(isAngelMode && /capital|ventures|fund|partners|group|llc|ltd|inc\.|management/i.test(cand.name)),
        );
        for (const m of candidatesForPattern.slice(0, fastDuplicates ? 6 : 2)) {
          if (stopNow()) return;
          const emailRes = await withTimeout(
            findEmailForPerson({
              websiteUrl: origin,
              firstName: m.firstName,
              lastName: m.lastName,
              allowPatternFallback: true,
              verifySmtp,
              requireNameMatch: true,
              prefetchedPages: pages,
            }),
            5_000,
            null,
          );
          if (
            emailRes &&
            emailRes.email &&
            emailRes.verified &&
            isContactableInvestorEmail(emailRes.email, siteDomain, {
              rowKind: "person",
              firstName: m.firstName,
              lastName: m.lastName,
            }) &&
            (!isAngelMode || personalishMailbox(emailRes.email))
          ) {
            const payload = await applyAi(m, memberBase(m));
            const inserted = await insertLeadRecord(
              {
                ...payload,
                email: emailRes.email,
                emailVerified: 1,
                emailSource: emailRes.source,
                emailStatus: emailRes.emailStatus ?? "mx_verified",
              },
              sessionId,
              state,
              globalSeen,
            );
            if (inserted != null) {
              stats.saved++;
              if (!fastDuplicates) return;
              continue;
            }
            siteDebug(`${origin} | insert-rejected person-pattern name=${m.name} firmName="${firmName}" email=${emailRes.email} type=${ruleMeta.investorType}`);
          }
        }
      }

      // Angel-only mode requires a named person's email; role inboxes aren't angels.
      if (isAngelMode) {
        stats.noEmail++;
        siteDebug(`${origin} | noEmail(angel-mode) firmName="${firmName}" members=${rankedMembers.length} roleEmails=${allRoleEmails.length}`);
        return;
      }

      // 3) Firm-level lead from a whitelisted role/pitch inbox published on the site.
      if (stopNow()) return;
      const orderedEmails = [...allRoleEmails].sort((a, b) => {
        const ap = ROLE_PREFERENCE_RE.test(a) ? 0 : 1;
        const bp = ROLE_PREFERENCE_RE.test(b) ? 0 : 1;
        return ap - bp;
      });
      const candidates = Array.from(new Set(orderedEmails))
        .filter((e) => isContactableInvestorEmail(e, siteDomain, { rowKind: "firm" }))
        .slice(0, 6);
      if (candidates.length === 0) {
        stats.noEmail++;
        siteDebug(`${origin} | noEmail firmName="${firmName}" allRoleEmails=[${allRoleEmails.join(",")}] members=${rankedMembers.length}`);
        return;
      }
      let bestSiteEmail: string | null = null;
      let bestEmailStatus = "unverified";
      for (const cand of candidates) {
        const check = await verifyEmailAddress(cand, { smtpCheck: verifySmtp });
        if (check.valid) {
          bestSiteEmail = cand;
          bestEmailStatus = check.status;
          break;
        }
      }
      if (!bestSiteEmail) {
        stats.verifyFail++;
        siteDebug(`${origin} | verifyFail firmName="${firmName}" candidates=[${candidates.join(",")}]`);
        return;
      }

      const insertedId = await insertLeadRecord(
        {
          sessionId,
          userId,
          sourceType,
          niche: meta.niche,
          city: meta.city,
          country: meta.country,
          name: firmName,
          phone: ruleMeta.phone,
          website: origin,
          rating: null,
          reviewsCount: null,
          address: firmName,
          email: bestSiteEmail,
          emailVerified: 1,
          emailSource: "website_scraped",
          emailStatus: bestEmailStatus,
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
      if (insertedId != null) {
        stats.saved++;
      } else {
        siteDebug(`${origin} | insert-rejected firmRow firmName="${firmName}" email=${bestSiteEmail} type=${ruleMeta.investorType}`);
      }
    }
  };

  const processOrigins = async (entries: Array<[string, SiteMeta]>) => {
    await Promise.all(
      entries.map(([origin, meta]) =>
        siteLimit(async () => {
          if (stopNow()) return;
          if (processedOrigins.has(origin)) return;
          processedOrigins.add(origin);
          if (await waitIfPaused(sessionId, state)) return;
          if (claimedOrigins.has(origin)) return;
          claimedOrigins.add(origin);
          try {
            await processOneSite(origin, meta);
          } catch (err) {
            // One bad site must never kill the crawl.
            siteDebug(`${origin} | EXCEPTION ${(err as Error)?.message || err}`);
          } finally {
            maybeLogStats();
          }
        }),
      ),
    );
  };

  const enqueueOrigins = (entries: Array<[string, SiteMeta]>) => {
    const fresh: Array<[string, SiteMeta]> = [];
    for (const [o, meta] of entries) {
      if (queuedOrigins.has(o) || processedOrigins.has(o) || claimedOrigins.has(o)) continue;
      const h = extractDomain(o);
      if (h && seenHosts.has(h)) continue;
      if (h) seenHosts.add(h);
      fresh.push([o, meta]);
    }
    if (fresh.length === 0) return;
    for (const [o, meta] of fresh) {
      queuedOrigins.add(o);
      if (!targetOrigins.has(o)) targetOrigins.set(o, meta);
    }
    processPromises.push(processOrigins(fresh).catch(() => {}));
  };

  const considerOrigin = (origin: string, meta: { niche: string; city: string; country: string }, via = "") => {
    if (stopNow()) return;
    if (capReached()) return;
    if (processedOrigins.has(origin) || queuedOrigins.has(origin) || claimedOrigins.has(origin)) return;
    const host = extractDomain(origin);
    if (!host || isBlockedInvestorHost(host)) return;
    if (seenHosts.has(host)) return;
    if (SKIP_DISCOVERY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return;
    if (!isFirmWebsite(origin)) return;
    discoveredOrigins.add(origin);
    siteDebug(`queued ${origin} via ${via.slice(0, 90)}`);
    const siteMeta: SiteMeta = {
      niche: meta.niche || defaultNiche,
      city: meta.city || "Global",
      country: meta.country || (meta.city ? (cityCountryMap[meta.city] ?? "Global") : "Global"),
    };
    enqueueOrigins([[origin, siteMeta]]);
  };

  const addPendingFirmName = (name: string, meta: { niche: string; city: string; country: string }) => {
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2) return;
    if (isJunkFirmName(clean) || looksLikeJunkPhrase(clean)) return;
    const key = clean.toLowerCase();
    if (resolvedFirmNames.has(key) || pendingFirmNames.has(key)) return;
    if (pendingFirmNames.size + resolvedFirmNames.size >= MAX_PENDING_FIRM_NAMES) return;
    pendingFirmNames.set(key, {
      name: clean,
      meta: {
        niche: meta.niche || defaultNiche,
        city: meta.city || "Global",
        country: meta.country || "Global",
      },
    });
  };

  const resolveFirmNameToOrigin = async (name: string): Promise<string | null> => {
    if (stopNow()) return null;
    try {
      const hits = await collectSearchHits(null, `"${name}" investor official website`, 1, undefined, stopNow);
      for (const h of hits) {
        try {
          const u = new URL(h.href);
          const host = u.hostname.toLowerCase().replace(/^www\./, "");
          if (directoryForHost(host)) continue;
          if (SKIP_DISCOVERY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) continue;
          if (isBlockedInvestorHost(host)) continue;
          if (isFirmWebsite(u.origin)) return u.origin;
        } catch {}
      }
    } catch {}
    return null;
  };

  const mineLinkPages = async (
    urls: string[],
    meta: { niche: string; city: string; country: string },
    opts: { maxPages?: number; maxLinksPerPage?: number; pageConcurrency?: number } = {},
    via = "mine",
  ) => {
    if (stopNow()) return [];
    const targets = urls.slice(0, opts.maxPages ?? 8);
    const pageOrigins: string[][] = targets.map(() => []);
    const pageLim = pLimit(Math.max(1, opts.pageConcurrency ?? targets.length));
    await Promise.all(
      targets.map((url, idx) =>
        pageLim(async () => {
          const html = await fetchPage(url, 8000);
          if (!html) {
            siteDebug(`mineFail ${url} via ${via.slice(0, 80)}`);
            return;
          }
          try {
            const $ = cheerio.load(html);
            const pageHost = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
            const maxPerPage = opts.maxLinksPerPage ?? 120;
            // Skip tables of startups / portfolio companies (fundingwatcher's
            // "Company | What they do …" table) — only investor/fund tables are
            // valid lead sources on directory pages.
            const tableExcluded = new WeakMap<object, boolean>();
            const isExcludedTable = (tableEl: object | undefined): boolean => {
              if (!tableEl) return false;
              const cached = tableExcluded.get(tableEl);
              if (cached !== undefined) return cached;
              const headerCells = $(tableEl as never)
                .find("tr")
                .first()
                .find("th,td")
                .map((__, c) => $(c).text().replace(/\s+/g, " ").trim().toLowerCase())
                .get();
              const excluded = headerCells.some((c) =>
                /^(company|companies|startup|startups|what they do|portfolio compan(?:y|ies)|latest portfolio companies|business)$/.test(c),
              );
              tableExcluded.set(tableEl, excluded);
              return excluded;
            };
            const originsHere: string[] = [];
            const seenHere = new Set<string>();
            $("a[href]").each((_, el) => {
              if (originsHere.length >= maxPerPage) return;
              const href = $(el).attr("href");
              if (!href) return;
              const tableEl = $(el).closest("table").get(0);
              if (tableEl && isExcludedTable(tableEl)) return;
              try {
                const u = new URL(href, url);
                if (u.protocol !== "http:" && u.protocol !== "https:") return;
                const host = u.hostname.toLowerCase().replace(/^www\./, "");
                if (host === pageHost) return; // nav/self links — not firm sites
                if (directoryForHost(host)) return;
                if (SKIP_DISCOVERY_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return;
                if (isBlockedInvestorHost(host)) return;
                if (!isFirmWebsite(u.origin)) return;
                if (seenHere.has(u.origin)) return;
                seenHere.add(u.origin);
                originsHere.push(u.origin);
              } catch {}
            });
            pageOrigins[idx] = originsHere;
          } catch {}
        }),
      ),
    );
    if (stopNow()) return [];
    // Preserve seed-page priority order (specialised healthcare lists first)
    // instead of the order in which pages happened to finish downloading.
    const out = new Set<string>();
    for (const list of pageOrigins) for (const o of list) out.add(o);
    for (const origin of out) considerOrigin(origin, meta, via);
    return Array.from(out);
  };

  let queriesWithHits = 0;
  const discoverQuery = async (q: QueryMeta, maxPages: number) => {
    if (stopNow()) return;
    stats.queries++;
    let hits: Awaited<ReturnType<typeof collectSearchHits>> = [];
    try {
      hits = await collectSearchHits(null, q.query, maxPages, undefined, stopNow);
    } catch {
      return;
    }
    if (stopNow()) return;
    if (hits.length > 0) queriesWithHits++;
    stats.searchHits += hits.length;
    const dirPages: string[] = [];
    const listPages: string[] = [];
    for (const h of hits) {
      if (stopNow()) break;
      let u: URL;
      try {
        u = new URL(h.href);
      } catch {
        continue;
      }
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const dir = directoryForHost(host);
      if (dir) {
        if (dir.mineable) {
          if (dirPages.length < 5 && !minedDirPages.has(h.href)) {
            dirPages.push(h.href);
            minedDirPages.add(h.href);
          }
        } else {
          const name = firmNameFromDirectoryResult(h.title, h.snippet);
          if (name) addPendingFirmName(name, q);
        }
        continue;
      }
      // Curated "top healthcare VCs / micro-VC list" pages: mine their
      // outbound firm links instead of treating the list site as a lead.
      // Only niche-relevant list pages (healthcare/medtech/imaging) are mined;
      // generic "top micro VC funds in North America" pages mostly link to
      // generalist funds that fail the relevance gate and flood the queue.
      if (looksLikeInvestorListPage(h)) {
        const listText = `${h.title} ${h.snippet.slice(0, 200)} ${u.pathname}`;
        if (
          isTrustedListHost(host) &&
          (!nicheListRe || nicheListRe.test(listText)) &&
          listPages.length < 2 &&
          minedListPages.size < 30 &&
          !minedListPages.has(h.href)
        ) {
          listPages.push(h.href);
          minedListPages.add(h.href);
        }
        continue;
      }
      // Directory / list-seeking queries only yield real firms through the
      // known directories and trusted list pages above; loose search hits from
      // those queries are random companies/news sites and are not followed.
      if (q.kind === "dir" || q.kind === "list") continue;
      if (!isFundLikeSearchHit(host, h.title)) continue;
      considerOrigin(u.origin, q, `search:${q.query}`);
    }
    // Link mining runs in the background (bounded by the global fetch pool) so
    // the next query batch can start while list/directory pages are fetched.
    if (dirPages.length > 0) {
      miningPromises.push(
        mineLinkPages(dirPages, q, { maxPages: 4, maxLinksPerPage: 60 }, `dir:${dirPages[0]}`).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    if (listPages.length > 0) {
      miningPromises.push(
        mineLinkPages(listPages, q, { maxPages: 2, maxLinksPerPage: 50 }, `list:${listPages[0]}`).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
  };

  const runWave = async (qs: QueryMeta[], maxPages = 2) => {
    if (qs.length === 0) return;
    await Promise.all(
      qs.map((q) =>
        queryLimit(async () => {
          if (stopNow()) return;
          if (capReached()) return;
          if (await waitIfPaused(sessionId, state)) return;
          await discoverQuery(q, maxPages);
        }),
      ),
    );
  };

  const drainPendingFirmNames = async () => {
    if (pendingFirmNames.size === 0 || stopNow()) return;
    const entries = Array.from(pendingFirmNames.entries());
    pendingFirmNames.clear();
    const resolveLimit = pLimit(12);
    await Promise.all(
      entries.map(([key, entry]) =>
        resolveLimit(async () => {
          if (stopNow()) return;
          if (resolvedFirmNames.size >= MAX_RESOLVED_FIRM_NAMES) return;
          if (resolvedFirmNames.has(key)) return;
          resolvedFirmNames.add(key);
          const origin = await resolveFirmNameToOrigin(entry.name);
          if (origin) considerOrigin(origin, entry.meta, `resolve:${entry.name}`);
        }),
      ),
    );
  };

  const seenQueryKeys = new Set<string>();
  const dedupeQueries = (qs: QueryMeta[]): QueryMeta[] => {
    const out: QueryMeta[] = [];
    for (const q of qs) {
      const k = q.query.toLowerCase();
      if (seenQueryKeys.has(k)) continue;
      seenQueryKeys.add(k);
      out.push(q);
    }
    return out;
  };

  try {
    console.log(
      `[${sourceType}] session=${sessionId} | explicit=${targetOrigins.size} | target=${targetVolume} | types=${selectedTypes.join(", ") || "default"} | niches=${niches.join(", ") || "-"}`,
    );

    // 1) Explicit firm URLs first (streamed).
    if (targetOrigins.size > 0) {
      enqueueOrigins(Array.from(targetOrigins.entries()));
    }

    // 1b) Seed curated investor list pages right away: these are known niche
    // firm lists whose outbound links give high-precision origins in seconds.
    let seedStarted = false;
    const startSeedMining = () => {
      if (seedStarted || stopNow()) return;
      seedStarted = true;
      const seedContext = `${niches.join(" ")} ${selectedTypes.join(" ")}`;
      const seedUrls = SEED_LIST_PAGES
        .filter((s) => !seedContext.trim() || s.test.test(seedContext))
        .map((s) => s.url)
        .filter((u) => !minedListPages.has(u));
      if (seedUrls.length === 0) return;
      for (const u of seedUrls) minedListPages.add(u);
      miningPromises.push(
        mineLinkPages(
          seedUrls,
          { niche: defaultNiche, city: "Global", country: "Global" },
          { maxPages: seedUrls.length, maxLinksPerPage: 80, pageConcurrency: 5 },
          "seed",
        ).then(
          () => undefined,
          () => undefined,
        ),
      );
    };
    startSeedMining();

    // 2) Discovery: targeted investor templates + curated directories first,
    // then niche-specific list pages + remaining directories.
    const primaryLimit = Math.max(120, Math.min(220, targetVolume * 4));
    const primary = buildInvestorQueries(niches, selectedTypes, cities, cityCountryMap, primaryLimit);
    const listQueries = buildListPageQueries(niches, selectedTypes, 36);
    const dirQueries: QueryMeta[] = buildDirectoryQueries(
      niches.length > 0 ? niches : ["healthcare"],
      selectedTypes.length > 0 ? selectedTypes : ["VC Firm"],
      96,
    ).map((d) => ({
      query: d.query,
      niche: d.niche,
      city: "Global",
      country: "Global",
      kind: "dir" as const,
    }));

    // Wave 1: high-precision queries (niche/type templates + site: directories).
    // Wave 2: niche list-page queries + remaining templates/directories.
    const wave1 = dedupeQueries(interleave(primary.slice(0, 24), dirQueries.slice(0, 16)));
    const wave2 = dedupeQueries(
      interleave(
        listQueries.slice(0, 8),
        interleave(primary.slice(24), dirQueries.slice(16, 56)),
      ),
    );

    const poolSnapshot = () =>
      searchPoolStatus()
        .map((s) => `${s.name}:${s.coolingForMs > 0 ? `cool${Math.round(s.coolingForMs / 1000)}s` : s.failures > 0 ? `fail${s.failures}` : "ok"}`)
        .join(",");
    console.log(`[${sourceType}] session=${sessionId} | discovery queries: list=${listQueries.length} primary=${primary.length} directories=${dirQueries.length} cap=${maxDiscovered} explicit=${targetOrigins.size} pool=${poolSnapshot()}`);

    // Discovery runs in small batches (one results page per query) so the first
    // firm sites start processing within seconds and stopNow() is honoured
    // between batches instead of after one giant wave drains.
    const QUERY_BATCH = Math.max(8, Number(process.env.DISCOVERY_BATCH || 16));
    const runQueriesBatched = async (qs: QueryMeta[]) => {
      for (let i = 0; i < qs.length; i += QUERY_BATCH) {
        if (stopNow() || capReached()) break;
        await runWave(qs.slice(i, i + QUERY_BATCH), 1);
        if (stopNow()) break;
        if (pendingFirmNames.size >= 16) await drainPendingFirmNames();
      }
      if (!stopNow() && !capReached()) await drainPendingFirmNames();
    };

    const settleAll = async () => {
      for (let round = 0; round < 6; round++) {
        const m = miningPromises.length;
        const p = processPromises.length;
        await Promise.all(miningPromises);
        await Promise.all(processPromises);
        if (miningPromises.length === m && processPromises.length === p) break;
      }
    };

    for (let w = 0; w < 2; w++) {
      if (stopNow() || capReached()) break;
      const wave = w === 0 ? wave1 : wave2;
      await runQueriesBatched(wave);
      // Let background list/directory mining settle so the wave's real yield
      // is visible before choosing the next queries.
      await Promise.all(miningPromises);
      console.log(`[${sourceType}] session=${sessionId} | wave ${w + 1} done | discovered=${discoveredOrigins.size} processed=${stats.processed} homeFail=${stats.homeFail} leads=${state.leadsCount}/${targetVolume} pool=${poolSnapshot()}`);
    }

    // 3) Qualifier waves until target met or search truly exhausted.
    const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const qualifiers = ["email", "contact", "team", "portfolio", "about", "pitch us", "submit deck", "apply", "invest", "healthcare"];
    let emptyWaves = 0;
    for (const qualifier of qualifiers) {
      if (stopNow()) break;
      if (capReached()) {
        // Queue is full: work through what's already discovered first. Only
        // widen discovery when the target is still unmet after that.
        await settleAll();
        if (stopNow()) break;
        maxDiscovered = Math.min(8000, Math.max(maxDiscovered + 160, Math.round(maxDiscovered * 1.75)));
        console.log(`[${sourceType}] session=${sessionId} | extending discovery cap to ${maxDiscovered} (processed=${stats.processed}, leads=${state.leadsCount}/${targetVolume})`);
      }
      await Promise.all(miningPromises);
      const qs = dedupeQueries(buildExtraQueries(niches, selectedTypes, qualifier, 72));
      if (qs.length === 0) continue;
      let grew = false;
      // A rate-limit cooldown is NOT exhaustion: if a wave comes back empty
      // while the search pool is cooling / failing, wait for the soonest slot
      // and retry the same qualifier instead of counting it as a dead end.
      for (let attempt = 0; attempt < 3 && !stopNow(); attempt++) {
        if (attempt > 0) {
          const snap = searchPoolStatus();
          const cooling = snap.filter((s) => s.coolingForMs > 0);
          if (cooling.length > 0) {
            const soonest = Math.min(...cooling.map((s) => s.coolingForMs));
            const waitMs = Math.min(120_000, Math.max(1000, soonest + 750));
            console.log(`[${sourceType}] session=${sessionId} | wave="${qualifier}" search pool cooling (${poolSnapshot()}) — waiting ${Math.round(waitMs / 1000)}s before retry ${attempt}/2`);
            await sleepMs(waitMs);
          }
        }
        await Promise.all(miningPromises);
        const beforeOrigins = discoveredOrigins.size;
        const hitsBefore = stats.searchHits;
        await runQueriesBatched(qs);
        await Promise.all(miningPromises);
        console.log(`[${sourceType}] session=${sessionId} | wave="${qualifier}"${attempt > 0 ? ` retry=${attempt}` : ""} discovered +${discoveredOrigins.size - beforeOrigins} (total ${discoveredOrigins.size}) | hits +${stats.searchHits - hitsBefore} | leads=${state.leadsCount}/${targetVolume} pool=${poolSnapshot()}`);
        if (discoveredOrigins.size > beforeOrigins) {
          grew = true;
          emptyWaves = 0;
          break;
        }
        const pool = searchPoolStatus();
        const limited = pool.some((s) => s.coolingForMs > 0 || s.failures > 0);
        if (!limited) break; // healthy search and still nothing new → honest empty wave
      }
      if (stopNow()) break;
      if (!grew && searchPoolStatus().every((s) => s.coolingForMs === 0 && s.failures === 0)) {
        emptyWaves++;
        if (emptyWaves >= 2) break;
      }
    }

    // Make sure any still-running mining/site tasks finish (never cut off early).
    await settleAll();
    logStats();
    if (shouldFinalize) await finalizeSession(sessionId, state);
    console.log(`[${sourceType}] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
  } catch (err: any) {
    console.error(`[${sourceType}] session=${sessionId} FAILED:`, err?.message);
    if (shouldFinalize) await finalizeSession(sessionId, state, err?.message ?? "Investor scrape failed");
  }
}
