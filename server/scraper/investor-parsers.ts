import * as cheerio from "cheerio";

export function normalizeSiteUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    return u.origin;
  } catch {
    return null;
  }
}

export function cleanCities(cities: string[]): string[] {
  const list = (cities.length > 0 ? cities : [""]).map((c) =>
    /^(global|worldwide|anywhere|remote)$/i.test(c.trim()) ? "" : c.trim(),
  );
  return Array.from(new Set(list));
}

const GENERIC_FIRM_TITLES =
  /^(home|welcome|index|about|about us|contact|contact us|team|partners|404|page not found|access denied|just a moment|official website)$/i;

/**
 * Extract the homepage's "hero" text (title, meta/og description, headings,
 * first ~900 chars of body) used for investor classification and junk checks.
 * NOTE: strips script/style/noscript/svg from the passed Cheerio document.
 */
export function extractHeroText($: cheerio.CheerioAPI): {
  title: string;
  description: string;
  ogType: string;
  hero: string;
} {
  const clean = (s: string | undefined | null) => (s || "").replace(/\s+/g, " ").trim();
  const title = clean($("title").first().text());
  const metaDesc = clean($('meta[name="description"]').attr("content"));
  const ogDesc = clean($('meta[property="og:description"]').attr("content"));
  const ogType = clean($('meta[property="og:type"]').attr("content")).toLowerCase();
  const description = metaDesc || ogDesc;
  const headings = $("h1, h2, h3")
    .map((_, h) => clean($(h).text()))
    .get()
    .filter(Boolean)
    .slice(0, 8)
    .join(" ");
  $("script, style, noscript, svg").remove();
  const body = clean($("body").text()).slice(0, 900);
  const hero = clean(`${title} ${metaDesc} ${ogDesc} ${headings} ${body}`);
  return { title, description, ogType, hero };
}

export function deriveFirmName($: cheerio.CheerioAPI, origin: string): string {
  const normalizeCaps = (s: string): string => {
    const letters = s.replace(/[^A-Za-z]/g, "");
    if (letters.length < 3 || letters !== letters.toUpperCase()) return s;
    // "PICUS CAPITAL" → "Picus Capital"; keep short / vowel-less acronyms (VC, AI, MBX, HTGF).
    return s
      .split(/\s+/)
      .map((token) =>
        token
          .split("-")
          .map((part) => {
            const core = part.replace(/[^A-Za-z]/g, "");
            if (core.length < 4 || !/[AEIOUY]/.test(core)) return part;
            return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
          })
          .join("-"),
      )
      .join(" ");
  };
  const cleanDisplayName = (raw: string): string => {
    const name = raw.replace(/\s+/g, " ").trim();
    if (!name.includes("|")) return normalizeCaps(name);
    const parts = name.split("|").map((p) => p.trim()).filter(Boolean);
    if (parts.length !== 2) return normalizeCaps(parts[0] || name);
    const [a, b] = parts;
    const pageHead = /^(home|homepage|about|about us|portfolio|team)$/i;
    const combineHead = /^(venture fund|venture capital|vc|investments?|capital|fund)$/i;
    // "Home | Acme Ventures" → "Acme Ventures"
    if (pageHead.test(a) && !pageHead.test(b)) return normalizeCaps(b);
    if (pageHead.test(b) && !pageHead.test(a)) return normalizeCaps(a);
    // "Venture Fund | Boehringer Ingelheim" → "Boehringer Ingelheim Venture Fund"
    if (combineHead.test(a) && !combineHead.test(b)) return normalizeCaps(`${b} ${a}`);
    if (combineHead.test(b) && !combineHead.test(a)) return normalizeCaps(a);
    return normalizeCaps(b.length >= 2 ? b : a);
  };
  const ogRaw = $('meta[property="og:site_name"]').attr("content")?.trim();
  const og = ogRaw ? cleanDisplayName(ogRaw) : "";
  if (og && og.length >= 2 && og.length <= 60 && !GENERIC_FIRM_TITLES.test(og)) return og;
  const title = $("title").first().text().trim();
  if (title) {
    const parts = title.split(/[|\-–—:·]/).map((s) => s.trim()).filter(Boolean);
    const combineHead = /^(venture fund|venture capital|vc|investments?|capital|fund)$/i;
    if (parts.length === 2 && combineHead.test(parts[0]) && !GENERIC_FIRM_TITLES.test(parts[1])) {
      return normalizeCaps(`${parts[1]} ${parts[0]}`);
    }
    for (const part of parts) {
      const cleaned = normalizeCaps(part);
      if (cleaned.length >= 2 && cleaned.length <= 60 && !GENERIC_FIRM_TITLES.test(cleaned)) {
        return cleaned;
      }
    }
  }
  const slug = new URL(origin).hostname.replace(/^www\./, "").split(".")[0];
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : origin;
}

/** Normalize team-member names scraped in ALL CAPS / lowercase from sites. */
export function normalizePersonName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name) return name;
  const letters = name.replace(/[^A-Za-z]/g, "");
  if (letters.length <= 2) return name;
  const allCaps = letters === letters.toUpperCase();
  const allLower = letters === letters.toLowerCase();
  if (!allCaps && !allLower) return name;
  return name
    .split(" ")
    .map((word) =>
      word
        .split("-")
        .map((part) =>
          part ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase() : part,
        )
        .join("-"),
    )
    .join(" ");
}

export interface ParsedTeamMember {
  name: string;
  firstName: string;
  lastName: string;
  roleTitle: string | null;
  linkedinUrl: string | null;
  email: string | null;
}

export const ROLE_KEYWORDS =
  /\b(managing partner|general partner|founding partner|partner|principal|vice president|vp|associate|director|analyst|investor|founder|co-founder|chair|venture partner|operating partner|entrepreneur in residence|eir|head of)\b/i;

export const TEAM_LIKE_URL_RE =
  /\/(team|people|partners|leadership|about|about-us|who-we-are|contact|contact-us|founders|investment-team)(\/|$)/i;

export const SKIP_DISCOVERY_HOSTS = [
  "linkedin.com", "crunchbase.com", "angel.co", "wellfound.com", "pitchbook.com",
  "wikipedia.org", "forbes.com", "techcrunch.com", "bloomberg.com", "businessinsider.com",
  "signal.nfx.com", "openvc.app", "builtin.com", "clutch.co", "yelp.com",
  "facebook.com", "twitter.com", "x.com", "instagram.com", "youtube.com",
  "bing.com", "google.com", "duckduckgo.com", "microsoft.com", "reddit.com",
  "geeksforgeeks.org", "investopedia.com", "coursera.org", "medium.com", "substack.com",
  "github.com", "slideshare.net", "scribd.com", "hubspot.com", "carta.com",
  "prnewswire.com", "businesswire.com", "globenewswire.com", "finsmes.com", "vcnewsdaily.com",
  "theglobeandmail.com", "nytimes.com", "bbc.com", "cnn.com", "reuters.com", "wsj.com",
  "ft.com", "theguardian.com", "economist.com", "washingtonpost.com", "cnbc.com",
  "axios.com", "sifted.eu", "tech.eu", "venturebeat.com", "theverge.com", "wired.com",
  "arstechnica.com", "business-standard.com", "livemint.com", "economictimes.indiatimes.com",
  "yourstory.com", "inc42.com", "vccircle.com", "quora.com", "glassdoor.com", "indeed.com",
  "g2.com", "producthunt.com", "amazon.com", "apple.com", "news.google.com",
  // Social/scraped-content/news hosts that show up in "top VCs" list searches but
  // are never firm sites and rarely yield clean firm links.
  "pinterest.com", "notion.site", "thebrain.com", "qz.com", "fortune.com",
  "techstartups.com", "calcalistech.com", "globaldata.com", "mddionline.com",
  "eu-startups.com", "hartagereport.com", "investorhunt.co", "shizune.co",
];

// Words that show up in team-card headings but are NOT part of a person's name
// — CTA buttons, nav labels, page titles and job titles all get scraped as
// "team members" otherwise ("Get Involved", "How We Invest", "Chief Financial
// Officer", "Pitch Deck Analysis"…).
const NON_NAME_WORDS = new Set([
  // CTA / nav
  "get", "got", "how", "we", "us", "our", "your", "the", "and", "or", "of", "to", "in",
  "for", "with", "join", "learn", "more", "read", "view", "meet", "contact", "pitch",
  "submit", "deck", "apply", "start", "book", "demo", "subscribe", "download",
  "newsletter", "involved", "match", "matches", "sign", "up", "login", "register",
  "home", "about", "services", "solutions", "careers", "pricing", "faq", "news",
  "press", "events", "webinars", "resources", "blog", "search", "menu", "next",
  "previous", "back", "continue", "save", "share", "follow", "tweet", "listen",
  // legal / footer / navigation / event labels that read like names
  "privacy", "policy", "policies", "terms", "conditions", "cookie", "cookies",
  "legal", "accessibility", "sitemap", "disclaimer", "copyright", "rights",
  "reserved", "digital", "subscriptions", "subscription", "podcast", "podcasts",
  "episode", "episodes", "insider", "premium", "membership", "member", "members",
  "final", "event", "events", "attendee", "attendees", "local", "leader", "leaders",
  "chasing", "signature", "signatures", "advisory", "council", "councils",
  "committee", "committees", "panel", "panels", "mentor", "mentors", "speaker",
  "speakers", "expert", "experts", "ambassador", "ambassadors", "fellow", "fellows",
  "scholar", "scholars", "academy", "course", "courses", "bootcamp", "training",
  "workshop", "workshops", "session", "sessions", "agenda", "schedule",
  "registration", "register", "tickets", "ticket", "sponsor", "sponsors",
  "sponsorship", "exhibitor", "exhibitors", "partnering",
  // analysis / marketing phrases that read like names
  "analysis", "calculator", "framework", "ceiling", "growth", "insights",
  "report", "guide", "checklist", "template", "examples", "strategies", "strategy",
  "practices", "practise", "plays", "playbook", "canvas",
  // titles & credentials
  "chief", "officer", "financial", "president", "director", "manager", "head",
  "partner", "partners", "vp", "vice", "chairman", "chair", "executive", "owner",
  "lead", "founder", "cofounder", "co", "founding", "managing", "operating",
  "marketing", "sales", "talent", "people", "product", "legal",
  "communications", "relations", "board", "member", "advisor",
  "intern", "team", "staff",
  // firm words that leak into cards
  "capital", "ventures", "venture", "group", "fund", "funds", "holdings",
  "syndicate", "institute", "studio", "labs", "inc", "llc", "ltd", "company",
  "investing", "invest", "investor", "investors", "investment", "investments", "nexus",
  "founders", "bio", "hub", "space", "collective", "club", "association",
  "ecosystem", "community", "network", "platform", "accelerator", "program",
  "portfolio", "companies", "startup", "startups",
]);

export function isLikelyPersonName(text: string): boolean {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length < 4 || cleaned.length > 48) return false;
  if (/[@\d/\\|{}[\]<>]/.test(cleaned)) return false;
  const words = cleaned.split(" ");
  if (words.length < 2 || words.length > 4) return false;
  if (/^(our team|about us|learn more|read more|contact us|get in touch|join us|view bio|meet the|pitch us|submit deck)$/i.test(cleaned)) {
    return false;
  }
  if (!words.every((w) => /^[\p{Lu}][\p{L}'’.-]{0,20}$/u.test(w))) return false;
  // All-caps acronyms ("AI", "VC", "CEO", "B2B") mark headings/labels, not names.
  if (words.some((w) => /^[A-Z]{2,4}$/.test(w))) return false;
  // Every word must look like a name word — reject CTA/nav/title phrases.
  return !words.some((w) => NON_NAME_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, "")));
}

// Marketing / CTA phrases that are never a real firm name — used to reject
// firm-level leads derived from page titles like "The Best Pitch Deck Examples".
const JUNK_PHRASE_WORDS = new Set([
  "get", "got", "how", "learn", "more", "read", "join", "subscribe", "download",
  "newsletter", "pitch", "deck", "submit", "apply", "examples", "example",
  "analysis", "calculator", "framework", "involved", "matches", "match", "best",
  "free", "tools", "tool", "template", "templates", "scripts", "checklist",
  "guide", "report", "insights", "playbook", "outreach", "cold", "webinar",
  "webinars", "signup", "demo", "book", "schedule", "estimate", "pricing",
  "contact", "about", "services", "solutions", "careers", "questions", "answers",
  "list", "sheet", "sheets", "spreadsheet", "database", "directory", "sample",
  "samples", "swipe", "file", "doc", "docs", "airtable",
]);

export function looksLikeJunkPhrase(text: string | null | undefined): boolean {
  if (!text) return false;
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.length < 2) return false; // single words are fine ("Signal", "Antler")
  return words.some((w) => JUNK_PHRASE_WORDS.has(w));
}

export function extractTeamMembers($: cheerio.CheerioAPI): ParsedTeamMember[] {
  const seen = new Set<string>();
  const members: ParsedTeamMember[] = [];

  // Look for cards/containers holding a LinkedIn /in/ link or a heading + role keyword
  $("div, li, article, section").each((_, el) => {
    const $el = $(el);
    // Skip huge page wrappers
    if ($el.find("div, li, article").length > 18) return;

    const liHref = $el.find('a[href*="linkedin.com/in/"]').first().attr("href") || null;
    const mailHref = $el.find('a[href^="mailto:"]').first().attr("href") || null;
    const cardText = $el.text().replace(/\s+/g, " ").trim();
    if (!cardText || cardText.length > 350) return;

    const rawHeading =
      $el.find("h2, h3, h4, h5, strong").first().text().replace(/\s+/g, " ").trim() ||
      $el.find("a").first().text().replace(/\s+/g, " ").trim();

    if (!rawHeading || !isLikelyPersonName(rawHeading)) return;

    const heading = normalizePersonName(rawHeading);
    const roleMatch = cardText.replace(rawHeading, "").trim();
    const hasRole = ROLE_KEYWORDS.test(roleMatch);
    if (!hasRole && !liHref) return;

    const key = heading.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const parts = heading.split(" ");
    const firstName = parts[0] ?? "";
    const lastName = parts.slice(1).join(" ");

    let roleTitle: string | null = null;
    if (hasRole) {
      const m = roleMatch.match(ROLE_KEYWORDS);
      // Try extracting concise role line
      const lines = $el
        .find("p, span, div")
        .map((__, c) => $(c).text().replace(/\s+/g, " ").trim())
        .get()
        .filter((t) => t && t !== rawHeading && t !== heading && t.length <= 65 && ROLE_KEYWORDS.test(t));
      roleTitle = lines[0] ?? (m ? m[0] : null);
    }

    const email = mailHref
      ? mailHref.replace(/^mailto:/i, "").split(/[?#]/)[0].trim().toLowerCase()
      : null;

    members.push({
      name: heading,
      firstName,
      lastName,
      roleTitle,
      linkedinUrl: liHref ? liHref.split("?")[0] : null,
      email: email && email.includes("@") ? email : null,
    });
  });

  return members;
}

export function rankMember(m: ParsedTeamMember): number {
  const role = (m.roleTitle || "").toLowerCase();
  let score = 0;
  if (/general partner|managing partner|founding partner|founder|co-founder|chair/.test(role)) score += 100;
  else if (/partner|principal|president|ceo|managing director/.test(role)) score += 80;
  else if (/investor|venture|director|head/.test(role)) score += 50;
  if (/associate|analyst|intern|assistant|advisor/.test(role)) score -= 60;
  if (m.email) score += 15;
  if (m.linkedinUrl) score += 5;
  return score;
}

export function nicheQueryVariants(niche: string): string[] {
  const n = niche.trim().toLowerCase();
  if (!n) return [niche];
  if (/health|medical|medtech|life\s*science|biotech|pharma/.test(n)) {
    return Array.from(new Set([
      niche, "health tech", "digital health", "healthcare venture capital",
      "medtech", "healthcare",
    ]));
  }
  if (/imaging|radiology|diagnostic/.test(n)) {
    return Array.from(new Set([
      niche, "medical imaging", "radiology", "medical imaging AI", "diagnostics",
    ]));
  }
  const words = niche.split(/\s+/).filter(Boolean);
  return words.length > 1 ? [niche, words[0]] : [niche];
}
