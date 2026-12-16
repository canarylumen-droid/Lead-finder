import * as cheerio from "cheerio";

/**
 * Person-name extraction for business websites.
 *
 * The goal is high precision, not maximum recall: for outreach we would rather
 * leave `contactName` empty than store a company name, a city, a services list
 * or a heading as if it were a real person.
 */
export interface PersonCandidate {
  name: string;
  firstName: string;
  lastName: string;
  role: string | null;
  score: number;
}

export interface PersonExtractionOptions {
  /** Business name from the listing — only used for defensive filtering. */
  businessName?: string | null;
  /** Accept names that appear without a role word nearby (noisier). */
  allowUnlabeled?: boolean;
  /** Max candidates returned (default 12). */
  limit?: number;
}

const ROLE_PATTERNS: Array<{ re: RegExp; label: string; weight: number }> = [
  // English + local-language equivalents — many lead sites are not written in
  // English ("Fundador: Juan Pérez", "Geschäftsführer: Hans Müller").
  { re: /\b(?:co[- ]?founders?|founders?|founded by|established by|created by|built by|fundador(?:a)?|fondateur(?:rice)?|gr[uü]nder|fundatore|oprichter|za[łl]o[żz]yciel)\b/i, label: "Founder", weight: 90 },
  { re: /\b(?:co[- ]?owners?|owners?|proprietors?|proprietress|owner[- ]operators?|run by|started by|owned and operated by|due[ñn]o|dueno|propietari[oa]|propri[ée]taire|inhaber|eigent[uü]mer|titolare|dono|eigenaar|w[łl]a[śs]ciciel)\b/i, label: "Owner", weight: 90 },
  { re: /\b(?:presidents?|ceo|chief executive(?: officer)?|managing directors?|managing partners?|gerente(?: general)?|pr[eé]sident|gesch[aä]ftsf[uü]hrer|amministratore delegato|directeur-g[eé]n[eé]ral|dyrektor)\b/i, label: "President / CEO", weight: 80 },
  { re: /\b(?:general managers?|operations directors?|director of operations|g[eé]rant)\b/i, label: "Director", weight: 65 },
  { re: /\b(?:directors?|principals?|partners?|responsable|responsabile|directeur|direttore)\b/i, label: "Director", weight: 60 },
  { re: /\b(?:managers?|supervisors?|foremen|lead technicians?|master plumbers?|master electricians?|encargad[oa]|kierownik)\b/i, label: "Manager", weight: 45 },
  { re: /\b(?:meet the team|our team|team member|team)\b/i, label: "Team", weight: 20 },
];

/**
 * Words that show up near role words on business sites but are never part of a
 * person's name. Includes niche vocabulary, company suffixes, locations,
 * website chrome and sentence-starting words.
 */
const NAME_STOP = new Set<string>([
  // Services / niches
  "water", "damage", "damages", "restoration", "restorations", "fire", "smoke",
  "mold", "mould", "roof", "roofs", "roofing", "roofer", "roofers", "plumber",
  "plumbers", "plumbing", "pipe", "pipes", "heating", "cooling", "hvac", "boiler",
  "boilers", "furnace", "furnaces", "repair", "repairs", "replacement",
  "replacements", "installation", "installations", "cleaning", "cleaners",
  "janitorial", "commercial", "residential", "emergency", "flood", "floods",
  "leak", "leaks", "waterproofing", "service", "services", "company", "companies",
  "group", "groups", "solutions", "specialists", "specialist", "experts", "expert",
  "systems", "system", "contractors", "contractor", "contracting", "construction",
  "remediation", "mitigation", "cleanup", "clean", "pros", "professionals",
  "associates", "enterprises", "electrician", "electricians", "electrical",
  "landscaping", "landscaper", "landscapers", "lawn", "gardening", "dental",
  "dentist", "dentists", "orthodontics", "orthodontist", "clinic", "clinics",
  "medical", "health", "healthcare", "chiropractic", "chiropractor", "veterinary",
  "vet", "salon", "spa", "barber", "barbershop", "law", "legal", "attorney",
  "attorneys", "lawyer", "lawyers", "realty", "real", "estate", "realtor",
  "realtors", "insurance", "agency", "agencies", "financial", "finance",
  "accounting", "accountant", "accountants", "tax", "marketing", "media",
  "digital", "tech", "technology", "software", "consulting", "consultants",
  "consultant", "auto", "automotive", "mechanic", "mechanics", "towing",
  "detailing", "car", "cars", "truck", "trucks", "restaurant", "restaurants",
  "cafe", "cafes", "coffee", "bar", "grill", "pizza", "bakery", "catering",
  "hotel", "hotels", "motel", "travel", "tours", "shop", "shops", "store",
  "stores", "market", "markets", "academy", "school", "institute", "training",
  "fitness", "gym", "yoga", "photography", "photographer", "design", "designs",
  "designer", "builders", "builder", "building", "buildings", "developments",
  "development", "properties", "property", "management", "maintenance", "moving",
  "movers", "storage", "logistics", "pest", "control", "security", "locksmith",
  "glass", "garage", "doors", "windows", "flooring", "paving", "concrete",
  "masonry", "painting", "painters", "painter", "drywall", "insulation",
  "siding", "fencing", "pool", "pools", "irrigation", "septic", "welding",
  "machine", "manufacturing", "industrial", "and", "sons", "brothers", "bros",

  // Roles / generic business words
  "manager", "director", "founder", "co-founder", "owner", "co-owner",
  "president", "vice", "general", "head", "senior", "junior", "chief", "officer",
  "ceo", "cfo", "coo", "cto", "partner", "principal", "proprietor", "the", "for",
  "with", "from", "your", "our", "you", "we", "us", "their", "this", "that",
  "these", "those", "free", "new", "best", "top", "more", "home", "homes",
  "house", "family", "families", "licensed", "certified", "insured", "bonded",
  "owned", "operated", "established", "founded", "serving", "trusted", "award",
  "winning", "years", "year", "yrs", "day", "days", "night", "nights", "week",
  "weeks", "month", "months", "available", "call", "email", "phone", "address",
  "hours", "contact", "about", "meet", "team", "teams", "staff", "people",
  "person", "welcome", "quality", "guarantee", "guaranteed", "reviews",
  "review", "rating", "read", "learn", "click", "here", "book", "schedule",
  "request", "get", "find", "see", "view", "visit", "today", "tomorrow", "now",
  "open", "closed", "business", "local", "locally", "proudly", "since", "story",

  // Places & geo
  "york", "texas", "ohio", "chicago", "london", "manchester", "birmingham",
  "leeds", "glasgow", "england", "america", "american", "united", "states",
  "kingdom", "canada", "australia", "florida", "california", "county", "city",
  "town", "village", "street", "road", "avenue", "drive", "lane", "court",
  "place", "plaza", "heights", "park", "springs", "hills", "beach", "north",
  "south", "east", "west", "saint", "mount", "fort", "point", "los", "las",
  "san", "santa", "el", "la", "st", "ft",

  // Months / days / titles
  "january", "february", "march", "april", "june", "july", "august",
  "september", "october", "november", "december", "monday", "tuesday",
  "wednesday", "thursday", "friday", "saturday", "sunday", "mr", "mrs", "ms",
  "miss", "dr", "prof", "sir", "jr", "sr", "ii", "iii", "iv",

  // Website chrome
  "privacy", "policy", "policies", "terms", "conditions", "sitemap", "copyright",
  "rights", "reserved", "facebook", "instagram", "twitter", "linkedin",
  "youtube", "google", "yahoo", "bing", "maps", "map", "website", "site",
  "page", "pages", "menu", "login", "sign", "signup", "register", "account",
  "cart", "faq", "faqs", "blog", "news", "press", "careers", "jobs", "apply",
  "quote", "quotes", "estimate", "estimates", "payment", "payments",
  "financing", "warranty", "testimonials", "testimonial", "gallery", "portfolio",

  // Marketing headings / ad copy that get mistaken for names
  "what", "why", "how", "when", "where", "who", "customer", "customers",
  "happy", "qualified", "umbrella", "tank", "tanks", "emptying", "empty",
  "cost", "costs", "fair", "heat", "pump", "pumps", "blocked", "blockage",
  "drain", "drains", "guarantee", "affordable", "reliable", "professional",
  "experienced", "friendly", "trusted", "local", "emergency", "fast", "quick",
  "whatsapp", "request", "callback", "click", "call", "book", "order", "buy",
  "lead", "engineer", "engineers", "technician", "technicians", "installer",
  "installers", "plumber", "form", "page", "today", "quote", "consultation",
  "fully", "compliant", "gas", "safe", "registered", "approved", "accredited",
  "rated", "satisfaction", "workmanship", "obligation", "instant", "online",
  "drainage", "sewer", "sewers", "sewage", "location", "locations", "member",
  "members", "level", "bpec", "nvq", "guilds", "out", "charge", "charges",
  "no", "yes", "callout", "area", "areas", "covering", "based", "details",
  "information", "enquiry", "enquiries", "message", "thank", "thanks",
  "grant", "grants", "ready", "scheme", "schemes", "voucher", "vouchers",
  "funding", "boiler", "boilers",

  // Service / trade headings that read like a two-word name
  // ("Power Washing", "Blocked Drains", "Wet Room Fitting"). Deliberately
  // excludes words that are common surnames (Carpenter, Baker, Mason…).
  "power", "washing", "wash", "pressure", "jetting", "unblocking", "unblock",
  "clearing", "clearance", "inspection", "inspections", "survey", "surveys",
  "renewable", "renewables", "solar", "bathroom", "bathrooms", "kitchen",
  "kitchens", "tiling", "tile", "plastering", "plasterer", "gutter", "gutters",
  "guttering", "chimney", "chimneys", "damp", "proofing", "patio", "patios",
  "decking", "fascia", "fascias", "soffit", "soffits", "rendering", "brickwork",
  "pointing", "radiator", "radiators", "thermostat", "thermostats", "cylinder",
  "cylinders", "taps", "sinks", "showers", "toilets", "valve", "valves",
  "vacuum", "carpets", "carpet", "upholstery", "asbestos", "legionella",
  "testing", "testers", "certificate", "certificates", "lettings", "letting",
  "rentals", "rental", "driveway", "driveways", "hedge", "hedges",
  "artificial", "lawns", "turf", "roofline", "emergencycall", "callout",
  "availability", "availabilitycheck", "satisfactioncheck",
]);

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Strip honorifics, trailing titles and ALL-CAPS formatting. */
export function cleanPersonName(raw: string): string | null {
  if (!raw) return null;
  let name = raw
    .normalize("NFKC")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  name = name.replace(/^(?:mr|mrs|ms|miss|dr|prof|sir)\.?\s+/i, "");
  name = name.replace(
    /\s+(?:owner|co[- ]?owner|founder|co[- ]?founder|ceo|president|manager|director|partner|principal)\b.*$/i,
    "",
  );
  name = name.replace(/[.,;:|/\\]+$/g, "").trim();
  if (!name) return null;

  if (name === name.toUpperCase() && /\p{L}/u.test(name) && name.length > 3) {
    name = name
      .toLowerCase()
      .replace(/(^|[\s'-])(\p{L})/gu, (_match: string, sep: string, char: string) => sep + char.toUpperCase());
  }
  return name;
}

/** True only for plausible 2–4 word human names (no company/heading noise). */
export function isLikelyPersonName(raw: string): boolean {
  const name = cleanPersonName(raw);
  if (!name) return false;

  const tokens = name.split(" ").filter(Boolean);
  if (tokens.length < 2 || tokens.length > 4) return false;

  let realWords = 0;
  for (const token of tokens) {
    const bare = token.replace(/[.'’\-]/g, "");
    if (!bare || !/^\p{L}{1,25}$/u.test(bare)) return false;
    // Reject glued-together UI text ("CustomersWhat", "QualifiedMCS",
    // "WhatsApp", "UsRequest"). Real internal capitals only happen after
    // known name particles (McDonald, MacKenzie, DeSantis, O'Brien).
    if (/[a-z][A-Z]/.test(bare)) {
      const allowedParticle =
        /^(?:Mc|Mac|De|Di|Da|La|Le|Van|Von|St)/.test(token) || /^O['’]/.test(token);
      if (!allowedParticle) return false;
    }
    const lower = bare.toLowerCase();
    if (NAME_STOP.has(lower)) return false;
    if (bare.length >= 2) realWords++;
  }
  return realWords >= 2;
}

/**
 * Words that are fine in a two-word name context but are never a first name
 * on their own ("Owner: Studio", "James – Est"). Companion to NAME_STOP for
 * single-token extractions.
 */
const SINGLE_NAME_STOP = new Set<string>([
  "est", "estd", "inc", "llc", "ltd", "co", "uk", "usa", "llp", "plc",
  "studio", "creative", "custom", "premier", "luxury", "elite", "master",
  "senior", "junior", "direct", "global", "national", "official", "whole",
  "total", "complete", "general", "main", "front", "back", "home", "best",
  "top", "new", "free", "welcome", "open", "online", "local", "family",
  "quality", "premises", "located", "based", "serving", "familyrun",
]);

/**
 * True for a plausible single-token first name ("Owner: James"). Stricter
 * than isLikelyPersonName because there is no second word to corroborate it:
 * pure letters only, 3–18 chars, and outside every service/website word.
 */
export function isLikelyFirstName(raw: string): boolean {
  const name = cleanPersonName(raw);
  if (!name) return false;
  const bare = name.replace(/[.'’\-]/g, "");
  if (!/^\p{L}{3,18}$/u.test(bare)) return false;
  // Glued UI text ("CustomersWhat") — same rule as isLikelyPersonName.
  if (/[a-z][A-Z]/.test(name)) return false;
  const lower = bare.toLowerCase();
  if (NAME_STOP.has(lower) || SINGLE_NAME_STOP.has(lower)) return false;
  return true;
}

function roleFromContext(context: string): { label: string; weight: number } | null {
  for (const pattern of ROLE_PATTERNS) {
    if (pattern.re.test(context)) return { label: pattern.label, weight: pattern.weight };
  }
  return null;
}

/**
 * Pick the role word CLOSEST to the name instead of the first one in a wide
 * window. On team pages ("John Smith Founder ... Jane Doe Manager") this stops
 * Jane from inheriting John's "Founder" label just because it appears nearby.
 */
function roleNearestToName(
  text: string,
  start: number,
  end: number,
): { label: string; weight: number } | null {
  const before = text.slice(Math.max(0, start - 50), start);
  const after = text.slice(end, Math.min(text.length, end + 60));

  const hits: Array<{ label: string; weight: number; distance: number }> = [];

  for (const pattern of ROLE_PATTERNS) {
    // "Owner: John" — role directly before the name wins ties.
    const beforeRe = new RegExp(pattern.re.source, "gi");
    let match: RegExpExecArray | null;
    while ((match = beforeRe.exec(before))) {
      hits.push({
        label: pattern.label,
        weight: pattern.weight,
        distance: before.length - (match.index + match[0].length) + 1,
      });
    }

    // "John Smith — Founder" — role directly after the name.
    const afterRe = new RegExp(pattern.re.source, "gi");
    while ((match = afterRe.exec(after))) {
      hits.push({ label: pattern.label, weight: pattern.weight, distance: match.index });
    }
  }

  if (hits.length === 0) return null;
  hits.sort((a, b) => a.distance - b.distance);
  return { label: hits[0].label, weight: hits[0].weight };
}

function normalizeRole(role: string | null | undefined): string | null {
  if (!role) return null;
  const cleaned = role.replace(/\s+/g, " ").replace(/[.,;|]+$/g, "").trim();
  if (!cleaned) return null;
  for (const pattern of ROLE_PATTERNS) {
    if (pattern.re.test(cleaned)) return pattern.label;
  }
  return cleaned.length <= 40 ? cleaned : cleaned.slice(0, 40).trim();
}

function typeList(value: unknown): string[] {
  if (typeof value === "string") return [value.toLowerCase()];
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase());
  }
  return [];
}

function roleFromKey(key: string): string | null {
  if (key.startsWith("founder")) return "Founder";
  if (key.startsWith("owner")) return "Owner";
  return null;
}

/**
 * Extract people from JSON-LD: founder/owner/employee nodes and Person nodes
 * with a job title. This is the most reliable source on modern sites.
 */
function collectJsonLdPeople(
  $: cheerio.CheerioAPI,
  add: (name: string, role: string | null, score: number, allowSingle?: boolean) => void,
): void {
  const nodes: Array<Record<string, unknown>> = [];

  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      const data: unknown = JSON.parse($(element).html() || "null");
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) {
          for (const item of value) walk(item);
          return;
        }
        if (!value || typeof value !== "object") return;
        const record = value as Record<string, unknown>;
        nodes.push(record);
        for (const child of Object.values(record)) {
          if (child && typeof child === "object") walk(child);
        }
      };
      walk(data);
    } catch {
      // Invalid JSON-LD is common — ignore it.
    }
  });

  for (const node of nodes) {
    if (typeList(node["@type"]).includes("person")) {
      const name = typeof node.name === "string" ? node.name : "";
      const jobTitle = typeof node.jobTitle === "string" ? node.jobTitle : null;
      if (name) {
        // A titled Person node still has to beat prose founders: score it from
        // the role it actually names, not a flat bonus for being Person markup.
        const role = jobTitle ? roleFromContext(jobTitle) : null;
        add(name, jobTitle, jobTitle ? 40 + (role?.weight ?? 0) : 45);
      }
    }

    for (const key of ["founder", "founders", "owner", "owners", "employee", "employees", "member", "members"]) {
      const value = node[key];
      if (!value) continue;
      const values = Array.isArray(value) ? value : [value];
      for (const item of values) {
        if (typeof item === "string") {
          add(item, roleFromKey(key), roleFromKey(key) ? 85 : 40);
          continue;
        }
        if (!item || typeof item !== "object") continue;
        const person = item as Record<string, unknown>;
        const name = typeof person.name === "string" ? person.name : "";
        if (!name) continue;
        const jobTitle =
          typeof person.jobTitle === "string"
            ? person.jobTitle
            : typeof person.roleName === "string"
              ? person.roleName
              : null;
        const keyRole = roleFromKey(key);
        const titleRole = jobTitle ? roleFromContext(jobTitle) : null;
        // Explicit founder/owner JSON-LD is the strongest signal on the page.
        const score = keyRole ? 130 : jobTitle ? 40 + (titleRole?.weight ?? 0) : 45;
        add(name, jobTitle ?? keyRole, score);
      }
    }
  }
}

/**
 * Scan visible text for runs of capitalised words and keep only windows that
 * look like names near a role word. The sliding windows avoid the classic
 * "Owner: John Smith" bug where "Owner John" swallows the real name.
 */
function extractPeopleFromText(
  text: string,
  opts: PersonExtractionOptions,
  add: (name: string, role: string | null, score: number, allowSingle?: boolean) => void,
): void {
  const runRe =
    /(?<![\p{L}\p{N}'’.\-])((?:\p{Lu}[\p{L}'’.\-]{1,26})(?:\s+(?:\p{Lu}[\p{L}'’.\-]{1,26})){1,3})(?![\p{L}\p{N}])/gu;

  let match: RegExpExecArray | null;
  while ((match = runRe.exec(text))) {
    const tokens = match[1].split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;

    const role = roleNearestToName(text, match.index, match.index + match[0].length);

    // "Team" windows are almost always headings or ad copy, not a person with a
    // job title. Only manager-level roles (or explicit unlabeled mode) qualify.
    if ((!role || role.weight < 40) && !opts.allowUnlabeled) continue;

    for (let size = Math.min(4, tokens.length); size >= 2; size--) {
      for (let start = 0; start + size <= tokens.length; start++) {
        const name = tokens.slice(start, start + size).join(" ");
        if (!isLikelyPersonName(name)) continue;
        // Longest window wins ties so "John Michael Smith" beats its parts.
        const score = (role?.weight ?? 10) + size * 2 + (start === 0 ? 1 : 0);
        add(name, role?.label ?? null, score);
      }
    }
  }

  // "Owner: James" / "James — Founder": some sites print only a first name.
  // The run extractor above needs two words and isLikelyPersonName needs two
  // words — so handle first-name-only mentions here, gated hard on the token
  // sitting IMMEDIATELY next to a real role word (never bare headings).
  const strongRoleSource =
    "co[- ]?founders?|founders?|co[- ]?owners?|owners?|proprietors?|proprietress|" +
    "presidents?|ceo|chief executive(?: officer)?|managing directors?|managing partners?|" +
    "directors?|principals?|partners?|managers?|supervisors?|general managers?";
  const singleMentions: Array<{ re: RegExp; roleIdx: number; nameIdx: number }> = [
    {
      re: new RegExp(`\\b(${strongRoleSource})\\b\\s*[:\\-–—]\\s*(\\p{Lu}[\\p{L}'’.\\-]{1,17})`, "gu"),
      roleIdx: 1,
      nameIdx: 2,
    },
    {
      re: new RegExp(`(\\p{Lu}[\\p{L}'’.\\-]{1,17})\\s*[–—\\-]\\s*\\b(${strongRoleSource})\\b`, "gu"),
      roleIdx: 2,
      nameIdx: 1,
    },
  ];
  for (const { re, roleIdx, nameIdx } of singleMentions) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const token = match[nameIdx];
      if (!token || !isLikelyFirstName(token)) continue;
      // Score 72: above an unlabeled full name, below any role-labeled one —
      // "Owner: James" outranks "Jane Doe" with no title, but "John Smith
      // Founder" (95) still wins when both exist.
      add(token, normalizeRole(match[roleIdx]), 72, true);
    }
  }
}

/**
 * Catch names introduced by human phrases ("Thank you for your enquiry,
 * Quosim Mosoud", "My name is Jane Doe", "Regards, John Smith") that have no
 * job-title word nearby. These are high-precision person contexts rather than
 * unlabeled headings, so they are safe even on marketing pages.
 */
const NAME_PHRASES: Array<{ re: RegExp; weight: number }> = [
  { re: /\b(?:my name is|i am|i'?m|you can speak (?:with|to)|speak (?:with|to)|ask for)\b/gi, weight: 78 },
  {
    re: /\b(?:thank you for your (?:enquiry|inquiry|message|call)|thanks for (?:your )?(?:enquiry|inquiry|message|call)|sincerely|kind regards|best regards|regards|cheers|signed|written by|posted by)\b/gi,
    weight: 68,
  },
];

function extractPeopleFromPhrases(
  text: string,
  add: (name: string, role: string | null, score: number, allowSingle?: boolean) => void,
): void {
  const nameRun = /((?:[A-Z][\p{L}'’.\-]{1,26})(?:\s+(?:[A-Z][\p{L}'’.\-]{1,26})){1,2})/gu;

  for (const { re, weight } of NAME_PHRASES) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 90);
      nameRun.lastIndex = 0;
      const nameMatch = nameRun.exec(tail);
      if (!nameMatch) continue;
      // The name must follow immediately (only commas/whitespace between).
      if (!/^[\s,:;\-–—]*$/.test(tail.slice(0, nameMatch.index))) continue;
      const name = nameMatch[1];
      if (!isLikelyPersonName(name)) continue;
      add(name, null, weight + name.split(" ").length * 2);
    }
  }
}

/**
 * Extract plausible people from one page of HTML, ordered best-first.
 * JSON-LD candidates outrank prose candidates; owner/founder prose beats team.
 */
export function extractPersonCandidatesFromHtml(
  html: string,
  opts: PersonExtractionOptions = {},
): PersonCandidate[] {
  if (!html) return [];

  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(html);
  } catch {
    return [];
  }

  const found = new Map<string, PersonCandidate>();
  const businessKey = opts.businessName ? normalizeKey(opts.businessName) : "";
  const add = (rawName: string, role: string | null, score: number, allowSingle = false): void => {
    const name = cleanPersonName(rawName);
    if (!name) return;
    const plausible = allowSingle
      ? isLikelyPersonName(name) || isLikelyFirstName(name)
      : isLikelyPersonName(name);
    if (!plausible) return;

    const parts = name.split(" ");
    const firstName = parts[0] ?? "";
    const lastName = parts[parts.length - 1] ?? "";
    const key = normalizeKey(name);
    if (!key) return;
    // Never store the business itself as its own contact person.
    if (businessKey && key === businessKey) return;

    const existing = found.get(key);
    if (existing) {
      existing.score = Math.max(existing.score, score);
      if (!existing.role && role) existing.role = normalizeRole(role);
      return;
    }
    found.set(key, {
      name,
      firstName,
      lastName,
      role: normalizeRole(role),
      score,
    });
  };

  collectJsonLdPeople($, add);

  // The site's author metadata is often the only name on the page
  // (<meta name="author" content="John Smith"> / <title>John Smith – Owner…).
  const metaAuthor = $('meta[name="author"], meta[property="author"]')
    .first()
    .attr("content")
    ?.trim();
  if (metaAuthor) add(metaAuthor, null, 65, true);

  // Cheerio's text() glues block elements together ("Customer ReviewsOur
  // Team"), which fabricates fake capitalised runs. Insert separators first.
  $("script, style, noscript, svg, iframe, template").remove();
  $("br").replaceWith(" ");
  $(
    "p, div, li, h1, h2, h3, h4, h5, h6, section, article, header, footer, nav, " +
      "aside, main, td, th, tr, table, ul, ol, figure, figcaption, blockquote, form, fieldset, label",
  ).each((_, element) => {
    $(element).append(" ");
  });

  // Team cards often carry the real name in alt/title/aria-label text
  // ("John Smith — Founder") while the visible caption is just a photo. Only
  // attributes that actually LABEL a role are useful — a bare image alt like
  // "Power Washing" would otherwise be read as a person's name. Built from
  // ROLE_PATTERNS (manager level and above) so it stays in sync with them.
  const attributeText: string[] = [];
  const attributeRoleRe = new RegExp(
    ROLE_PATTERNS.filter((pattern) => pattern.weight >= 40)
      .map((pattern) => pattern.re.source)
      .join("|"),
    "i",
  );
  $("[alt], [title], [aria-label]").each((_, element) => {
    for (const attr of ["alt", "title", "aria-label"]) {
      const value = $(element).attr(attr)?.trim();
      if (
        value &&
        value.length >= 3 &&
        value.length <= 160 &&
        attributeRoleRe.test(value)
      ) {
        attributeText.push(value);
      }
    }
  });

  // <title> carries names the body never shows ("John Smith – Owner | Acme").
  const titleText = $("title").text().replace(/\s+/g, " ").trim();
  const text = [titleText, $.text(), ...attributeText]
    .join("  ")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  extractPeopleFromText(text, opts, add);
  extractPeopleFromPhrases(text, add);

  let candidates = Array.from(found.values());

  // Drop partial names when the full name was also found on the page.
  candidates = candidates.filter(
    (candidate) =>
      !candidates.some(
        (other) =>
          other !== candidate &&
          other.name.length > candidate.name.length &&
          other.name.includes(candidate.name) &&
          other.score >= candidate.score,
      ),
  );

  candidates.sort((a, b) => b.score - a.score || b.name.length - a.name.length);
  return candidates.slice(0, opts.limit ?? 12);
}
