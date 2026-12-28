import * as cheerio from "cheerio";

export interface RuleInvestorMetadata {
  investorType: string;
  /** true when a rule actually matched the text (false = fallback label). */
  classified: boolean;
  stages: string | null;
  sectors: string | null;
  checkSize: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  crunchbaseUrl: string | null;
  angellistUrl: string | null;
  summaryText: string;
}

const INVESTOR_TYPE_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "Accelerator",    pattern: /\b(accelerator|incubator|cohort|demo\s*day|startup\s*studio|acceleration\s*program|startup\s*program|apply\s+to\s+(our|the)\s+program)\b/i },
  { label: "Family Office",  pattern: /\b(family\s*office|single[- ]family|multi[- ]family)\b/i },
  { label: "Corporate VC",   pattern: /\b(corporate\s*venture|corporate\s*vc|\bcvc\b|venture\s*arm|corporate\s*investor|corporate\s*innovation)\b/i },
  { label: "Syndicate",      pattern: /\b(syndicate|spv\s*fund|rolling\s*fund|angel\s*syndicate)\b/i },
  { label: "Angel Investor", pattern: /\b(angel\s*investor|angel\s*group|angel\s*network|angel\s*syndicate|angel\s*fund|super\s*angel|solo\s*angel|active\s*angel|angel\s*investments?|angel\s+invest(?:ing|ments?)?|angel[- ]backed|we\s+write\s+checks|angel\s*checks)\b/i },
  { label: "Micro VC",       pattern: /\b(micro[- ]?vc|micro\s*venture|nano\s*fund|solo\s*gp|first[- ]check\s*fund|first[- ]check\s*vc|emerging\s*manager)\b/i },
  { label: "Seed Fund",      pattern: /\b(pre[- ]?seed\s*(?:fund|firm|investor|vc|venture)|seed[- ]stage\s*(?:fund|firm|investor|vc|venture)|seed\s*fund|early[- ]stage\s*(?:fund|firm|investor|venture)|first[- ]check\s*(?:fund|investor)|seed\s+(?:and|&)\s+pre[- ]?seed|back(?:s|ing)?\s+(?:pre[- ]?seed|seed))\b/i },
  { label: "Growth Equity",  pattern: /\b(growth\s*equity|late[- ]stage|growth\s*fund|growth\s*equity\s*fund|series\s*[c-f])\b/i },
  // "VC Firm" is last and needs a strong signal: bare words like "ventures" or
  // "fund" appear on almost every startup site and used to swallow everything.
  { label: "VC Firm",        pattern: /\b(venture\s*capital(?:ist)?s?|venture\s*(?:firm|fund|partners|investments?)|vc\s*(?:firm|fund)|we(?:'re|\s+are)\s+a\s+venture|we(?:'re|\s+are)\s+[^.\n]{0,30}\binvestors?|portfolio\s*companies|early[- ]stage\s*(?:venture|vc|investor|investment)s?|early[- ]stage\s+founders|seed[- ]stage\s*(?:venture|vc|investor|investment)|investment\s*team|general\s*partner|managing\s*partner|check\s*size|we\s+invest\s+in|we\s+back\s+[^.\n]{0,40}\b(?:founders|startups?|start-ups?|companies)\b|we\s+partner\s+with\s+(?:[^.\n]{0,30}\s+)?founders|we(?:'ve|\s+have)\s+funded|fund(?:ed|s|ing)?\s+[^.\n]{0,25}\b(?:companies|startups?|start-ups?|founders)\b|invests?\s+in\s+(?:early|seed|pre[- ]?seed|healthcare|health|medical|digital\s*health|founders|startups?)|healthcare\s+investor|health\s*tech\s+investor)\b/i },
];

/** Label used when no rule matched the scraped text. */
export const UNCLASSIFIED_LABEL = "Investor";

/** Every investor type a user can select — picking all of these disables strict type filtering. */
export const ALL_INVESTOR_TYPES = [
  "VC Firm",
  "Angel Investor",
  "Micro VC",
  "Seed Fund",
  "Family Office",
  "Accelerator",
  "Corporate VC",
  "Syndicate",
  "Growth Equity",
] as const;

export type GeoFocus = "global" | "regional" | "unknown";

// Signals that the investor accepts founders regardless of where they are based.
const GLOBAL_GEO_SIGNALS: RegExp[] = [
  /\b(global|worldwide|international)\s+(founders?|startups?|companies|investors?|fund)\b/i,
  /\bfounders?\s+(anywhere|from anywhere|around the world|across the globe)\b/i,
  /\bbased\s+(anywhere|in any (country|location|market|geography))\b/i,
  /\bany\s+(location|geography|country|market)\b/i,
  /\bgeograph(y|ically)[ -]agnostic\b/i,
  /\blocation[ -]agnostic\b/i,
  /\bwe\s+(don'?t|do not)\s+care\s+where\b/i,
  /\binvest(s|ing)?\s+(globally|worldwide|anywhere)\b/i,
  /\bwithout\s+regard\s+to\s+(location|geography|where)\b/i,
  /\bremote[- ]first\b/i,
  /\bfounders?\s+(from|in)\s+(every|any)\s+country\b/i,
];

// Strong signals: the investor explicitly limits itself to a home region/country.
const STRONG_REGIONAL_SIGNALS: RegExp[] = [
  /\bwe\s+(only\s+)?(invest|fund|back|support)s?\s+[^.\n]{0,60}\b(based|located|residing)\s+in\b/i,
  /\bonly\s+(invest|fund|back|support)s?\s+[^.\n]{0,40}(founders?|startups?)\s+(based|located)\s+in\b/i,
  /\b(founders?|startups?)\s+(based|located)\s+in\s+(our|the)\s+(home\s+)?(country|region|market)\b/i,
  /\b(our|the)\s+(home|local|domestic)\s+(market|country|region)\b/i,
  /\b(local|regional)\s+(founders?|startups?|businesses)\b/i,
];

// Weaker regional signals: a specific country/region paired with a restriction.
const REGIONAL_GEO_SIGNALS: RegExp[] = [
  /\b(based|located)\s+in\s+(the\s+)?(us|u\.s\.a?\.?|united states|uk|united kingdom|eu|europe|india|africa|latam|latin america|dach|nordics|baltics|southeast asia|middle east|canada|australia|germany|france|spain|italy|nigeria|kenya|egypt|brazil|mexico|pakistan|bangladesh|philippines|indonesia|vietnam|thailand|japan|south korea|china)\b/i,
  /\b(uk|us|usa|eu|europe|india|africa|latam|dach|nordics|southeast asia|middle east|canada|australia|germany|france|nigeria|kenya|brazil|mexico|pakistan)[ -]based\b/i,
  // "only" is required: a bare "we invest in ambitious founders" says nothing
  // about geography and must not be read as region-only.
  /\bwe\s+only\s+(invest|fund|back|support)s?\s+in\b/i,
  /\bprimarily\s+(in|within|across)\s+(the\s+)?(us|uk|eu|europe|india|africa|asia|latin america)\b/i,
];

/** Does this investor accept global founders, or only its own region? */
export function extractGeoFocusFromText(text: string): GeoFocus {
  if (!text) return "unknown";
  const globalHits = GLOBAL_GEO_SIGNALS.filter((r) => r.test(text)).length;
  const strongRegional = STRONG_REGIONAL_SIGNALS.filter((r) => r.test(text)).length;
  const regionalHits = REGIONAL_GEO_SIGNALS.filter((r) => r.test(text)).length;
  const regionalScore = strongRegional * 2 + regionalHits;

  if (regionalScore > 0 && globalHits === 0) return "regional";
  if (globalHits > 0 && regionalScore === 0) return "global";
  if (globalHits > 0 && regionalScore > 0) {
    return regionalScore > globalHits ? "regional" : globalHits > regionalScore ? "global" : "unknown";
  }
  return "unknown";
}

/**
 * Classify an investor from scraped text.
 * When the user picked specific investor types, those are matched first so a
 * site that clearly says "angel group" is labelled Angel even if it also
 * mentions the word "ventures".
 * Returns null when no rule matched.
 */
export function matchInvestorRule(text: string, candidates?: string[]): string | null {
  const cand = (candidates ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  if (cand.length > 0) {
    const candSet = new Set(cand);
    // When the user selected specific types, only a match for one of those
    // types counts. Ancillary mentions of other types (e.g. "angel syndicate"
    // or "family office") must not discard an otherwise matching VC/seed firm.
    for (const rule of INVESTOR_TYPE_RULES) {
      if (candSet.has(rule.label.toLowerCase()) && rule.pattern.test(text)) return rule.label;
    }
    return null;
  }
  for (const rule of INVESTOR_TYPE_RULES) {
    if (rule.pattern.test(text)) return rule.label;
  }
  return null;
}

export function classifyInvestorType(text: string, fallback = "VC Firm", candidates?: string[]): string {
  return matchInvestorRule(text, candidates) ?? fallback;
}

const STAGE_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "Pre-Seed",  pattern: /\bpre[- ]?seed\b/i },
  { label: "Seed",      pattern: /(?<!pre[- ]?)\bseed\b/i },
  { label: "Series A",  pattern: /\bseries\s*a\b/i },
  { label: "Series B+", pattern: /\bseries\s*[b-f]\b/i },
  { label: "Growth",    pattern: /\bgrowth[- ]?stage\b|\blate[- ]?stage\b/i },
];

const SECTOR_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "AI",              pattern: /\b(ai|artificial\s*intelligence|machine\s*learning|genai|llm)\b/i },
  { label: "SaaS",            pattern: /\b(saas|software\s*as\s*a\s*service|cloud\s*software)\b/i },
  { label: "B2B",             pattern: /\b(b2b|enterprise\s*software|enterprise\s*tech)\b/i },
  { label: "Fintech",         pattern: /\b(fintech|financial\s*technology|payments|insurtech|defi)\b/i },
  { label: "Healthcare",      pattern: /\b(healthcare|health\s*tech|digital\s*health|medtech)\b/i },
  { label: "Biotech",         pattern: /\b(biotech|life\s*sciences|therapeutics|genomics)\b/i },
  { label: "Climate",         pattern: /\b(climate|cleantech|clean\s*energy|sustainability|decarbonization)\b/i },
  { label: "Consumer",        pattern: /\b(consumer|d2c|direct[- ]to[- ]consumer|commerce)\b/i },
  { label: "Crypto / Web3",   pattern: /\b(crypto|blockchain|web3)\b/i },
  { label: "DeepTech",        pattern: /\b(deep\s*tech|frontier\s*tech|quantum|photonics)\b/i },
  { label: "Cybersecurity",   pattern: /\b(cybersecurity|infosec|security\s*software)\b/i },
  { label: "Developer Tools", pattern: /\b(developer\s*tools|devtools|api\s*infrastructure|open\s*source)\b/i },
  { label: "Hardware",        pattern: /\b(hardware|robotics|autonomous|drones|semiconductor)\b/i },
  { label: "Marketplace",     pattern: /\b(marketplace|marketplaces)\b/i },
  { label: "EdTech",          pattern: /\b(edtech|education\s*tech)\b/i },
];

/** Extract funding stages mentioned in scraped profile/website text. */
export function extractStagesFromText(text: string): string | null {
  const matched = STAGE_RULES.filter((r) => r.pattern.test(text)).map((r) => r.label);
  return matched.length > 0 ? Array.from(new Set(matched)).join(", ") : null;
}

/** Extract investment sectors mentioned in scraped profile/website text. */
export function extractSectorsFromText(text: string): string | null {
  const matched = SECTOR_RULES.filter((r) => r.pattern.test(text)).map((r) => r.label);
  return matched.length > 0 ? Array.from(new Set(matched)).slice(0, 5).join(", ") : null;
}

/** Extract check/ticket size dollar amounts from investor website or bio copy without AI. */
export function extractCheckSizeFromText(text: string): string | null {
  const rangeCtx = text.match(
    /(?:check|cheque|ticket|invest(?:ment|s|ing)?|initial|allocation|round)[^.\n]{0,70}?(\$[0-9]+(?:\.[0-9]+)?\s*[kmKM]\b\s*(?:-|to|–|—)\s*\$[0-9]+(?:\.[0-9]+)?\s*[kmKM]\b)/i,
  );
  if (rangeCtx?.[1]) {
    return rangeCtx[1].replace(/\s*(?:-|to|–|—)\s*/i, " – ").replace(/([0-9])([km])/gi, (_, n, u) => `${n}${u.toUpperCase()}`);
  }

  const plainRange = text.match(/(\$[0-9]+(?:\.[0-9]+)?\s*[kK]\s*(?:-|to|–|—)\s*\$[0-9]+(?:\.[0-9]+)?\s*[kmKM]\b)/);
  if (plainRange?.[1]) {
    return plainRange[1].replace(/\s*(?:-|to|–|—)\s*/i, " – ").replace(/([0-9])([km])/gi, (_, n, u) => `${n}${u.toUpperCase()}`);
  }

  const singleCtx = text.match(
    /(?:initial|typical|average)?\s*(?:check|cheque|ticket)\s*(?:size|sizes|of)?[^.\n]{0,30}?((?:up to\s+)?\$[0-9]+(?:\.[0-9]+)?\s*[kmKM]\b)/i,
  );
  if (singleCtx?.[1]) {
    return singleCtx[1].replace(/([0-9])([km])/gi, (_, n, u) => `${n}${u.toUpperCase()}`).replace(/^up to/i, "Up to");
  }

  return null;
}

function cleanPhone(raw: string): string | null {
  const stripped = raw.replace(/^tel:/i, "").trim();
  const digits = stripped.replace(/[^0-9]/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (/^(\d)\1{6,}$/.test(digits)) return null;
  return stripped.slice(0, 26);
}

function resolveSocialUrl(href: string, baseUrl: string): string | null {
  try {
    const u = new URL(href, baseUrl);
    if (!u.protocol.startsWith("http")) return null;
    u.hash = "";
    u.search = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function isHostMatch(hostname: string, domains: string[]): boolean {
  const h = hostname.toLowerCase();
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Extract rule-based investor metadata, phone, social links & check size from fetched firm pages. */
export function extractMetadataFromPages(
  pages: Array<{ url: string; html: string | null }>,
  origin: string,
  defaults?: { investorType?: string; stages?: string | null; sectors?: string | null; candidates?: string[]; firmName?: string },
): RuleInvestorMetadata {
  let phone: string | null = null;
  let linkedinUrl: string | null = null;
  let twitterUrl: string | null = null;
  let crunchbaseUrl: string | null = null;
  let angellistUrl: string | null = null;
  const textChunks: string[] = [];
  let heroText = "";

  for (const p of pages) {
    if (!p.html) continue;
    const $ = cheerio.load(p.html);

    if (!phone) {
      $('a[href^="tel:"]').each((_, el) => {
        if (phone) return;
        const cleaned = cleanPhone($(el).attr("href") || "");
        if (cleaned) phone = cleaned;
      });
    }

    $("a[href]").each((_, el) => {
      const href = $(el).attr("href") || "";
      const abs = resolveSocialUrl(href, p.url || origin);
      if (!abs) return;

      let u: URL;
      try { u = new URL(abs); } catch { return; }
      const host = u.hostname.toLowerCase();
      const path = u.pathname.toLowerCase();

      if (!linkedinUrl && isHostMatch(host, ["linkedin.com"]) && (path.startsWith("/company/") || path.startsWith("/in/"))) {
        linkedinUrl = abs;
      } else if (
        !twitterUrl &&
        isHostMatch(host, ["twitter.com", "x.com"]) &&
        path.length > 1 &&
        !/^\/(intent|share|search|home|i|hashtag)(\/|$)/i.test(path) &&
        !/\/status\/\d+/i.test(path)
      ) {
        twitterUrl = abs;
      } else if (!crunchbaseUrl && isHostMatch(host, ["crunchbase.com"]) && (path.startsWith("/organization/") || path.startsWith("/person/"))) {
        crunchbaseUrl = abs;
      } else if (!angellistUrl && isHostMatch(host, ["wellfound.com", "angel.co"]) && path.length > 1) {
        angellistUrl = abs;
      }
    });

    const metaDesc = $('meta[name="description"]').attr("content")?.trim() || "";
    const ogDesc = $('meta[property="og:description"]').attr("content")?.trim() || "";
    const title = $("title").first().text().trim();
    const headings = $("h1, h2, h3").map((__, h) => $(h).text().trim()).get().slice(0, 12).join(" ");
    $("script, style, noscript").remove();
    const bodyText = $("body").text().replace(/\s+/g, " ").trim().slice(0, 4500);

    textChunks.push(`${title} ${metaDesc} ${ogDesc} ${headings} ${bodyText}`);
    if (!heroText) {
      heroText = `${title} ${metaDesc} ${ogDesc} ${headings} ${bodyText.slice(0, 1100)}`;
    }
  }

  const combinedText = textChunks.join(" ");
  const candidates = defaults?.candidates ?? [];
  // When a firm name is supplied (site engine), classify from the homepage
  // hero + meta first so news/portfolio pages that merely mention "venture
  // capital" further down can't turn a non-investor into a VC lead. Full page
  // text is only consulted when the firm name / domain actually looks like a fund.
  let matched: string | null;
  if (defaults?.firmName !== undefined) {
    const host = (() => {
      try { return new URL(origin).hostname.toLowerCase(); } catch { return ""; }
    })();
    const fundLike =
      /\b(ventures?|capital|partners?|fund|vc|angels?|family\s*office|accelerators?|syndicate|equity|investments?|holdings?)\b/i.test(defaults.firmName) ||
      /\.(vc|fund|capital|ventures)$/i.test(host);
    matched = matchInvestorRule(heroText, candidates);
    if (!matched && fundLike) matched = matchInvestorRule(combinedText, candidates);
  } else {
    matched = matchInvestorRule(combinedText, candidates);
  }
  // No rule matched: with a single user-selected type trust it, with several
  // fall back to a neutral label instead of forcing everything into "VC Firm".
  const fallbackType =
    matched ??
    (candidates.length === 1
      ? candidates[0]
      : candidates.length > 1
        ? UNCLASSIFIED_LABEL
        : defaults?.investorType || "VC Firm");
  const investorType = matched ?? fallbackType;
  const stages = extractStagesFromText(combinedText) || defaults?.stages || null;
  const sectors = extractSectorsFromText(combinedText) || defaults?.sectors || null;
  const checkSize = extractCheckSizeFromText(combinedText);

  return {
    investorType,
    classified: matched !== null,
    stages,
    sectors,
    checkSize,
    phone,
    linkedinUrl,
    twitterUrl,
    crunchbaseUrl,
    angellistUrl,
    summaryText: combinedText,
  };
}
