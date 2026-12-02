import * as cheerio from "cheerio";

export interface RuleInvestorMetadata {
  investorType: string;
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
  { label: "Accelerator",    pattern: /\b(accelerator|incubator|cohort|demo\s*day|startup\s*studio)\b/i },
  { label: "Family Office",  pattern: /\b(family\s*office|single[- ]family|multi[- ]family)\b/i },
  { label: "Corporate VC",   pattern: /\b(corporate\s*venture|corporate\s*vc|\bcvc\b|venture\s*arm)\b/i },
  { label: "Angel Investor", pattern: /\b(angel\s*investor|angel\s*group|angel\s*network|super\s*angel|solo\s*angel)\b/i },
  { label: "Syndicate",      pattern: /\b(syndicate|spv\s*fund|rolling\s*fund)\b/i },
  { label: "Micro VC",       pattern: /\b(micro[- ]?vc|nano\s*fund|solo\s*gp|first[- ]check\s*fund)\b/i },
  { label: "Seed Fund",      pattern: /\b(pre[- ]?seed\s*fund|seed\s*fund|seed[- ]stage\s*fund)\b/i },
  { label: "Growth Equity",  pattern: /\b(growth\s*equity|late[- ]stage|growth\s*fund)\b/i },
  { label: "VC Firm",        pattern: /\b(venture\s*capital|venture\s*firm|venture\s*partners|ventures|\bvc\b)\b/i },
];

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

/** Rule-based (zero-AI) classification of an investor or firm. */
export function classifyInvestorType(text: string, fallback = "VC Firm"): string {
  for (const rule of INVESTOR_TYPE_RULES) {
    if (rule.pattern.test(text)) return rule.label;
  }
  return fallback;
}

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
  defaults?: { investorType?: string; stages?: string | null; sectors?: string | null },
): RuleInvestorMetadata {
  let phone: string | null = null;
  let linkedinUrl: string | null = null;
  let twitterUrl: string | null = null;
  let crunchbaseUrl: string | null = null;
  let angellistUrl: string | null = null;
  const textChunks: string[] = [];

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
  }

  const combinedText = textChunks.join(" ");
  const investorType = classifyInvestorType(combinedText, defaults?.investorType || "VC Firm");
  const stages = extractStagesFromText(combinedText) || defaults?.stages || null;
  const sectors = extractSectorsFromText(combinedText) || defaults?.sectors || null;
  const checkSize = extractCheckSizeFromText(combinedText);

  return {
    investorType,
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
