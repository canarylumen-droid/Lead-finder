/**
 * Curated investor directory / database / network catalogue.
 *
 * 95+ real industry directories, databases, angel networks, associations,
 * accelerators and healthcare investment organisations. The discovery engine
 * turns these into `site:` SearXNG queries, mines outbound portfolio/member
 * links from link-rich pages, and (for paywalled databases) extracts firm
 * names from result titles so they can be resolved to an official website.
 */

export type DirectoryCategory =
  | "vc_directory"
  | "startup_db"
  | "angel_network"
  | "accelerator"
  | "association"
  | "healthcare"
  | "funding_news"
  | "marketplace";

export interface InvestorDirectory {
  name: string;
  host: string;
  category: DirectoryCategory;
  /** true = listing/member pages generally contain outbound firm links */
  mineable: boolean;
  /** 1 = high-yield for firm websites, 2 = medium, 3 = long tail */
  priority: 1 | 2 | 3;
}

const DIRS: InvestorDirectory[] = [
  // ── VC directories & startup databases ─────────────────────────────────────
  { name: "OpenVC", host: "openvc.app", category: "vc_directory", mineable: true, priority: 1 },
  { name: "Crunchbase", host: "crunchbase.com", category: "vc_directory", mineable: false, priority: 1 },
  { name: "Wellfound (AngelList Talent)", host: "wellfound.com", category: "startup_db", mineable: true, priority: 1 },
  { name: "AngelList", host: "angel.co", category: "startup_db", mineable: false, priority: 2 },
  { name: "Gust", host: "gust.com", category: "vc_directory", mineable: true, priority: 1 },
  { name: "F6S", host: "f6s.com", category: "startup_db", mineable: true, priority: 1 },
  { name: "Signal by NFX", host: "signal.nfx.com", category: "vc_directory", mineable: false, priority: 2 },
  { name: "Landscape.vc", host: "landscape.vc", category: "vc_directory", mineable: false, priority: 2 },
  { name: "Dealroom", host: "dealroom.co", category: "startup_db", mineable: false, priority: 2 },
  { name: "Tracxn", host: "tracxn.com", category: "startup_db", mineable: false, priority: 2 },
  { name: "CB Insights", host: "cbinsights.com", category: "startup_db", mineable: false, priority: 2 },
  { name: "PitchBook", host: "pitchbook.com", category: "startup_db", mineable: false, priority: 2 },
  { name: "VC4A", host: "vc4a.com", category: "vc_directory", mineable: true, priority: 1 },
  { name: "Foundersuite", host: "foundersuite.com", category: "vc_directory", mineable: false, priority: 2 },
  { name: "Visible.vc", host: "visible.vc", category: "vc_directory", mineable: false, priority: 3 },
  { name: "TopStartups", host: "topstartups.io", category: "vc_directory", mineable: true, priority: 1 },
  { name: "VCStack", host: "vcstack.co", category: "vc_directory", mineable: true, priority: 2 },
  { name: "FundersClub", host: "fundersclub.com", category: "vc_directory", mineable: true, priority: 2 },
  { name: "OurCrowd", host: "ourcrowd.com", category: "vc_directory", mineable: true, priority: 2 },
  { name: "SeedInvest", host: "seedinvest.com", category: "marketplace", mineable: true, priority: 2 },
  { name: "Netcapital", host: "netcapital.com", category: "marketplace", mineable: true, priority: 2 },
  { name: "Republic", host: "republic.co", category: "marketplace", mineable: true, priority: 2 },
  { name: "Wefunder", host: "wefunder.com", category: "marketplace", mineable: true, priority: 2 },
  { name: "MicroVentures", host: "microventures.com", category: "marketplace", mineable: true, priority: 2 },
  { name: "CircleUp", host: "circleup.com", category: "marketplace", mineable: false, priority: 3 },
  { name: "EquityNet", host: "equitynet.com", category: "marketplace", mineable: false, priority: 3 },
  { name: "LetsVenture", host: "letsventure.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Envestors", host: "envestors.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "Angel Investment Network", host: "angelinvestmentnetwork.co.uk", category: "angel_network", mineable: true, priority: 1 },
  { name: "Startup Genome", host: "startupgenome.com", category: "startup_db", mineable: false, priority: 3 },
  { name: "Dealroom Insights", host: "insights.dealroom.co", category: "funding_news", mineable: false, priority: 2 },

  // ── Angel networks & associations ──────────────────────────────────────────
  { name: "Angel Capital Association", host: "angelcapitalassociation.org", category: "association", mineable: true, priority: 1 },
  { name: "National Venture Capital Association", host: "nvca.org", category: "association", mineable: true, priority: 1 },
  { name: "British Private Equity & Venture Capital Association", host: "bvca.co.uk", category: "association", mineable: true, priority: 1 },
  { name: "Invest Europe", host: "investeurope.eu", category: "association", mineable: true, priority: 1 },
  { name: "African Private Equity and Venture Capital Association", host: "avca-africa.org", category: "association", mineable: true, priority: 1 },
  { name: "Latin American Venture Capital Association", host: "lavca.org", category: "association", mineable: true, priority: 1 },
  { name: "Singapore Venture & Private Capital Association", host: "svca.org.sg", category: "association", mineable: true, priority: 2 },
  { name: "Canadian Venture Capital & Private Equity Association", host: "cvca.ca", category: "association", mineable: true, priority: 1 },
  { name: "Irish Venture Capital Association", host: "ivca.ie", category: "association", mineable: true, priority: 2 },
  { name: "Australian Investment Council", host: "australianinvestmentcouncil.com.au", category: "association", mineable: true, priority: 2 },
  { name: "Hong Kong Venture Capital and Private Equity Association", host: "hkvca.org", category: "association", mineable: true, priority: 2 },
  { name: "Indian Venture and Alternate Capital Association", host: "ivca.org", category: "association", mineable: true, priority: 1 },
  { name: "New Zealand Private Capital Association", host: "nzprivatecapital.co.nz", category: "association", mineable: true, priority: 3 },
  { name: "European Business Angels Network", host: "eban.org", category: "association", mineable: true, priority: 1 },
  { name: "African Business Angel Network", host: "aban.org", category: "association", mineable: true, priority: 1 },
  { name: "American Investment Council", host: "investmentcouncil.org", category: "association", mineable: true, priority: 2 },
  { name: "Small Business Investor Alliance", host: "sbia.org", category: "association", mineable: true, priority: 2 },
  { name: "Healthcare Private Equity Association", host: "hcpca.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "Global Corporate Venturing", host: "globalcorporateventuring.com", category: "funding_news", mineable: false, priority: 2 },

  // ── Healthcare / medical imaging investors & ecosystems ─────────────────────
  { name: "StartUp Health", host: "startuphealth.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "Rock Health", host: "rockhealth.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "MedTech Innovator", host: "medtechinnovator.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "MassMedic", host: "massmedic.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "MedTech Europe", host: "medtecheurope.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "AdvaMed", host: "advamed.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "MATTER", host: "matter.health", category: "healthcare", mineable: true, priority: 1 },
  { name: "MedStartr", host: "medstartr.com", category: "healthcare", mineable: true, priority: 2 },
  { name: "Life Science Angels", host: "lifescienceangels.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "HealthTech Capital", host: "healthtechcapital.com", category: "healthcare", mineable: true, priority: 1 },
  { name: "Portfolia", host: "portfolia.co", category: "healthcare", mineable: true, priority: 1 },
  { name: "Astia", host: "astia.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "Startup Health Investors", host: "startuphealth.com", category: "healthcare", mineable: true, priority: 2 },
  { name: "BIO", host: "bio.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "MassBio", host: "massbio.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "California Life Sciences", host: "califesciences.org", category: "healthcare", mineable: true, priority: 1 },
  { name: "Life Sciences BC", host: "lifesciencesbc.ca", category: "healthcare", mineable: true, priority: 2 },
  { name: "Biotechgate", host: "biotechgate.com", category: "healthcare", mineable: false, priority: 2 },
  { name: "JLABS", host: "jlabs.jnjinnovation.com", category: "healthcare", mineable: true, priority: 2 },
  { name: "BioLabs", host: "biolabs.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "LabCentral", host: "labcentral.org", category: "healthcare", mineable: true, priority: 2 },
  { name: "Healthbox", host: "healthbox.com", category: "healthcare", mineable: true, priority: 2 },
  { name: "MedTech Boston", host: "medtechboston.com", category: "healthcare", mineable: false, priority: 3 },
  { name: "Life Science Nation", host: "lifesciencenation.com", category: "healthcare", mineable: true, priority: 1 },
  { name: "MedCity News", host: "medcitynews.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Fierce Biotech", host: "fiercebiotech.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Fierce Healthcare", host: "fiercehealthcare.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "MobiHealthNews", host: "mobihealthnews.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Medical Device Network", host: "medicaldevice-network.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Radiology Business", host: "radiologybusiness.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "HealthCare Business News", host: "hcbnews.com", category: "funding_news", mineable: false, priority: 3 },

  // ── Angel groups & networks ────────────────────────────────────────────────
  { name: "Golden Seeds", host: "goldenseeds.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Pipeline Angels", host: "pipelineangels.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "Band of Angels", host: "bandangels.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Sand Hill Angels", host: "sandhillangels.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Keiretsu Forum", host: "keiretsuforum.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Tech Coast Angels", host: "techcoastangels.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Alliance of Angels", host: "allianceofangels.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Launchpad Venture Group", host: "launchpadventuregroup.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "Sierra Angels", host: "sierraangels.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "Venture Catalysts", host: "venturecatalysts.in", category: "angel_network", mineable: true, priority: 1 },
  { name: "Indian Angel Network", host: "indianangelnetwork.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Mumbai Angels", host: "mumbaiangels.com", category: "angel_network", mineable: true, priority: 1 },
  { name: "Cairo Angels", host: "cairoangels.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "Lagos Angels Network", host: "lagosangelnetwork.com", category: "angel_network", mineable: true, priority: 2 },
  { name: "AngelHub", host: "angelhub.io", category: "angel_network", mineable: true, priority: 2 },

  // ── Accelerators / startup studios with portfolio pages ────────────────────
  { name: "Y Combinator Companies", host: "ycombinator.com", category: "accelerator", mineable: true, priority: 1 },
  { name: "Techstars Portfolio", host: "techstars.com", category: "accelerator", mineable: true, priority: 1 },
  { name: "500 Global Companies", host: "500.co", category: "accelerator", mineable: true, priority: 1 },
  { name: "Plug and Play", host: "plugandplaytechcenter.com", category: "accelerator", mineable: true, priority: 1 },
  { name: "MassChallenge", host: "masschallenge.org", category: "accelerator", mineable: true, priority: 1 },
  { name: "Dreamit Ventures", host: "dreamit.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "StartX", host: "startx.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Antler Portfolio", host: "antler.co", category: "accelerator", mineable: true, priority: 1 },
  { name: "Entrepreneur First", host: "joinef.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Betaworks", host: "betaworks.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Idealab", host: "idealab.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Rockstart", host: "rockstart.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Startupbootcamp", host: "startupbootcamp.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Founders Factory", host: "foundersfactory.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "HAX", host: "hax.co", category: "accelerator", mineable: true, priority: 2 },
  { name: "SOSV", host: "sosv.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "IndieBio", host: "indiebio.co", category: "accelerator", mineable: true, priority: 1 },
  { name: "Brinc", host: "brinc.vc", category: "accelerator", mineable: true, priority: 2 },
  { name: "Alchemist Accelerator", host: "alchemistaccelerator.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Newlab", host: "newlab.com", category: "accelerator", mineable: true, priority: 2 },
  { name: "Cambridge Innovation Center", host: "cic.com", category: "accelerator", mineable: false, priority: 3 },

  // ── Funding news / databases (firm names from headlines) ───────────────────
  { name: "FinSMEs", host: "finsmes.com", category: "funding_news", mineable: false, priority: 2 },
  { name: "VC News Daily", host: "vcnewsdaily.com", category: "funding_news", mineable: false, priority: 2 },
  { name: "StrictlyVC", host: "strictlyvc.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Crunchbase News", host: "news.crunchbase.com", category: "funding_news", mineable: false, priority: 2 },
  { name: "Healthcare VC News", host: "healthcarevcnews.com", category: "funding_news", mineable: false, priority: 3 },
  { name: "Startup Health News", host: "news.startuphealth.com", category: "funding_news", mineable: false, priority: 3 },
];

export const DIRECTORIES: InvestorDirectory[] = DIRS;

export const DIRECTORY_HOSTS: string[] = Array.from(new Set(DIRS.map((d) => d.host)));

export const MINEABLE_DIRECTORY_HOSTS: string[] = Array.from(
  new Set(DIRS.filter((d) => d.mineable).map((d) => d.host)),
);

export function directoryForHost(host: string | null | undefined): InvestorDirectory | null {
  const h = (host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return null;
  for (const d of DIRS) {
    if (h === d.host || h.endsWith(`.${d.host}`)) return d;
  }
  return null;
}

export function isDirectoryHost(host: string | null | undefined): boolean {
  return directoryForHost(host) !== null;
}

function typeKeyword(investorType: string): string {
  const t = investorType.toLowerCase();
  if (t.includes("micro")) return "micro vc";
  if (t.includes("angel")) return "angel investor";
  if (t.includes("seed")) return "seed fund";
  if (t.includes("family")) return "family office";
  if (t.includes("accelerator")) return "accelerator";
  if (t.includes("corporate")) return "corporate venture";
  if (t.includes("syndicate")) return "syndicate";
  if (t.includes("growth")) return "growth equity";
  return "venture capital";
}

/**
 * Build targeted `site:<directory>` queries across the curated catalogue.
 * Priority-1 directories come first and queries are interleaved by directory
 * (not by sector) so the first batch covers the widest source list.
 */
export function buildDirectoryQueries(
  sectors: string[],
  investorTypes: string[],
  limit = 96,
): Array<{ query: string; directory: InvestorDirectory; niche: string }> {
  const cleanSectors = (sectors.length > 0 ? sectors : ["healthcare"]).map((s) => s.trim()).filter(Boolean);
  const types = (investorTypes.length > 0 ? investorTypes : ["VC Firm"]).map((t) => t.trim()).filter(Boolean);
  const ordered = [...DIRS].sort((a, b) => a.priority - b.priority);

  const out: Array<{ query: string; directory: InvestorDirectory; niche: string }> = [];
  const seen = new Set<string>();

  // Round 1: one query per directory (covers all 100+ directories).
  for (const dir of ordered) {
    if (out.length >= limit) break;
    const sector = cleanSectors[out.length % cleanSectors.length];
    const type = types[out.length % types.length];
    const kw = typeKeyword(type);
    const sectorTerm = sector.toLowerCase();
    const query = dir.mineable
      ? `site:${dir.host} "${sectorTerm}" "${kw}"`
      : `site:${dir.host} "${sectorTerm}" "${kw}" portfolio`;
    const k = query.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ query, directory: dir, niche: sector });
  }

  // Round 2: extra query combinations for priority-1 directories.
  for (const dir of ordered.filter((d) => d.priority === 1)) {
    if (out.length >= limit) break;
    for (const sector of cleanSectors.slice(0, 2)) {
      for (const type of types.slice(0, 2)) {
        if (out.length >= limit) break;
        const kw = typeKeyword(type);
        const query = dir.mineable
          ? `site:${dir.host} ${sector.toLowerCase()} ${kw} contact`
          : `site:${dir.host} ${sector.toLowerCase()} ${kw} firm`;
        const k = query.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ query, directory: dir, niche: sector });
      }
    }
  }
  return out.slice(0, limit);
}

const DIRECTORY_TITLE_NOISE =
  /\b(crunchbase|wellfound|angellist|pitchbook|tracxn|dealroom|cb insights|f6s|gust|topstartups|openvc|profile|company profile|funding|investors?|directory|database|list of|the complete|top \d+|best \d+|jobs?|careers?|reviews?)\b/gi;

/**
 * Extract a plausible firm name from a directory/news result title for
 * databases whose pages are JS-heavy or paywalled (Crunchbase, PitchBook…).
 */
export function firmNameFromDirectoryResult(title: string, snippet: string): string | null {
  let t = (title || "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  // Drop common suffix/prefix decorations: "Acme Health - Crunchbase ..."
  t = t.split(/\s+[-–—|·]\s+/)[0]?.trim() || t;
  const cleaned = t
    .replace(/\b(inc\.?|llc|ltd\.?|gmbh|plc|corp\.?|corporation|company|profile|overview)\b/gi, " ")
    .replace(DIRECTORY_TITLE_NOISE, " ")
    .replace(/[|:–—].*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 3 || cleaned.length > 60) return null;
  if (cleaned.split(" ").length > 7) return null;
  if (!/^[A-Za-z0-9&.'’\- ]+$/.test(cleaned)) return null;
  // Only firm-like names: generic "investments / group / holdings / management"
  // entities are overwhelmingly family offices / asset managers, not VCs.
  if (!/\b(ventures?|venture|capital|partners?|fund|vc|angels?|syndicate|accelerator|health|healthtech|medtech|medical|imaging|biotech|labs?)\b/i.test(cleaned)) {
    return null;
  }
  if (/\b(top|best|list|how to|guide|what is|startups? to watch|investor list|directory)\b/i.test(cleaned)) return null;
  if (snippet && /\b(job|hiring|salary|revenue|employees)\b/i.test(snippet) && !/\b(invest|venture|fund|capital|partner|angel)\b/i.test(snippet)) {
    return null;
  }
  return cleaned;
}
