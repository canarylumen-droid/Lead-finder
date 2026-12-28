/**
 * Rebuild one master CSV from every lead source still available on this PC:
 *  - the live embedded database dump (all users/sessions)
 *  - the dashboard rows the user pasted from a deleted session
 *  - CSV exports in Downloads (healthcare / AI runs from Dec 22-25)
 *  - saved-lead lines in the current server log
 *
 * Rows are merged by email (or name+firm when there is no email), never
 * dropped for quality; a Quality Flag column marks junk so it can be filtered.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isJunkFirmName, isJunkPersonName } from "../server/scraper/investor-quality.js";
import { isFreeMailDomain, isValidEmail } from "../server/scraper/email-finder.js";

type Row = {
  id?: number | string;
  sessionId?: number | string;
  userId?: number | string;
  userEmail?: string;
  sourceType?: string;
  niche?: string;
  name?: string;
  firmName?: string;
  contactName?: string;
  contactRole?: string;
  roleTitle?: string;
  investorType?: string;
  email?: string;
  emailType?: string;
  emailStatus?: string;
  emailVerified?: number | string;
  emailSource?: string;
  genericEmail?: string;
  phone?: string;
  contactPhone?: string;
  website?: string;
  linkedinUrl?: string;
  twitterUrl?: string;
  crunchbaseUrl?: string;
  angellistUrl?: string;
  mapsUrl?: string;
  city?: string;
  country?: string;
  address?: string;
  stages?: string;
  sectors?: string;
  checkSize?: string;
  fundSize?: string;
  geoFocus?: string;
  hasPitchForm?: number | string;
  pitchFormUrl?: string;
  bio?: string;
  rating?: string;
  reviewsCount?: number | string;
  scrapedAt?: string;
  sources: Set<string>;
  inLiveDb: boolean;
  flags: Set<string>;
};

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ",") { row.push(cell); cell = ""; continue; }
    if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    if (c === "\r") continue;
    cell += c;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.replace(/^\uFEFF/, "").trim());
  return rows.slice(1).filter((r) => r.some((c) => c.trim())).map((r) => {
    const o: Record<string, string> = {};
    header.forEach((h, i) => { o[h] = (r[i] ?? "").trim(); });
    return o;
  });
}

const project = path.resolve(process.cwd());
const downloads = path.join(os.homedir(), "Downloads");
const stamp = new Date().toISOString().slice(0, 10);
const dbDumpPath = path.join(project, `leads_db_dump_${stamp}.json`);
const pastedPath = path.join(project, "recovered_pasted_leads.json");

function addTarget(map: Map<string, Row>, key: string, row: Partial<Row>, source: string, inDb: boolean, flags: string[] = []) {
  const existing = map.get(key);
  if (!existing) {
    map.set(key, {
      ...row,
      sources: new Set([source]),
      inLiveDb: inDb,
      flags: new Set(flags),
    });
    return;
  }
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || v === "") continue;
    const cur = (existing as any)[k];
    if (cur === null || cur === undefined || cur === "") (existing as any)[k] = v;
  }
  existing.sources.add(source);
  existing.inLiveDb = existing.inLiveDb || inDb;
  for (const f of flags) existing.flags.add(f);
}

function keyFor(row: Partial<Row>): string {
  const email = (row.email ?? "").trim().toLowerCase();
  if (email) return `email:${email}`;
  const firm = (row.firmName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const name = (row.name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const site = (row.website ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  return `nf:${name}|${firm}|${site}`;
}

function qualityFlags(row: Partial<Row>): string[] {
  const flags: string[] = [];
  const email = (row.email ?? "").trim().toLowerCase();
  const domain = email.includes("@") ? email.split("@")[1] : "";
  if (!email) flags.push("no email");
  else if (!isValidEmail(email)) flags.push("invalid email");
  else if (isFreeMailDomain(domain)) flags.push("free-mail");
  if (/\b(gmail|yahoo|hotmail|outlook|live|icloud|proton|mail\.ru|yandex)\b/i.test(domain)) flags.push("free-mail");
  if (domain === "vc.com" || /(^|\.)example\.(com|org)$/i.test(domain)) flags.push("placeholder email");
  if (/(jdoe|jane\.doe|john@vc\.com)/i.test(email)) flags.push("placeholder local");
  if (isJunkFirmName(row.firmName) || isJunkFirmName(row.name)) flags.push("junk name");
  if (isJunkPersonName(row.name)) flags.push("junk person");
  if (/(law|legal|bank|nhs|\.gov|\.edu|university|college|school|news|media)/i.test(domain)) flags.push("off-target domain");
  return Array.from(new Set(flags));
}

const map = new Map<string, Row>();
const dbKeyByEmail = new Map<string, string>();

function addRecovered(row: Partial<Row>, source: string, flags: string[]) {
  const email = (row.email ?? "").trim().toLowerCase();
  const dbKey = email ? dbKeyByEmail.get(email) : undefined;
  if (dbKey) {
    addTarget(map, dbKey, row, source, true, flags);
    return;
  }
  addTarget(map, keyFor(row), row, source, false, flags);
}

// 1) Live DB dump — keep every session record (one lead id = one saved lead),
// but merge later recovered copies into the first matching database row.
const dump = JSON.parse(fs.readFileSync(dbDumpPath, "utf8")) as { users: any[]; sessions: any[]; leads: any[] };
const userEmail = new Map<number, string>(dump.users.map((u) => [u.id, u.email]));
for (const l of dump.leads) {
  const row: Partial<Row> = {
    id: l.id,
    sessionId: l.sessionId,
    userId: l.userId,
    userEmail: userEmail.get(l.userId),
    sourceType: l.sourceType,
    niche: l.niche,
    name: l.name,
    firmName: l.firmName,
    contactName: l.contactName,
    contactRole: l.contactRole,
    roleTitle: l.roleTitle,
    investorType: l.investorType,
    email: l.email,
    emailType: l.emailType,
    emailStatus: l.emailStatus,
    emailVerified: l.emailVerified,
    emailSource: l.emailSource,
    genericEmail: l.genericEmail,
    phone: l.phone,
    contactPhone: l.contactPhone,
    website: l.website,
    linkedinUrl: l.linkedinUrl,
    twitterUrl: l.twitterUrl,
    crunchbaseUrl: l.crunchbaseUrl,
    angellistUrl: l.angellistUrl,
    mapsUrl: l.mapsUrl,
    city: l.city,
    country: l.country,
    address: l.address,
    stages: l.stages,
    sectors: l.sectors,
    checkSize: l.checkSize,
    fundSize: l.fundSize,
    geoFocus: l.geoFocus,
    hasPitchForm: l.hasPitchForm,
    pitchFormUrl: l.pitchFormUrl,
    bio: l.bio,
    rating: l.rating,
    reviewsCount: l.reviewsCount,
    scrapedAt: l.scrapedAt,
  };
  const key = `db:${l.id}`;
  addTarget(map, key, row, "live database", true, qualityFlags(row));
  const email = (l.email ?? "").trim().toLowerCase();
  if (email && !dbKeyByEmail.has(email)) dbKeyByEmail.set(email, key);
}

// 2) Dashboard leads pasted from a deleted session
const pasted = JSON.parse(fs.readFileSync(pastedPath, "utf8")) as any[];
for (const p of pasted) {
  const row: Partial<Row> = {
    name: p.name,
    firmName: p.firmName,
    investorType: p.investorType,
    email: p.email,
    website: p.website,
    stages: p.stages,
    sectors: p.sectors,
    checkSize: p.checkSize,
    roleTitle: p.roleTitle,
    bio: p.notes,
    sourceType: "recovered-dashboard",
    city: "Global",
    country: "Global",
  };
  addRecovered(row, "deleted dashboard session (pasted)", qualityFlags(row));
}

// 3) Downloads CSV exports
const csvFiles = [
  ["emails_only_leads_healthcare_1_2026-12-23.csv", "export 2026-12-23 healthcare #1"],
  ["leads_healthcare_364_2026-12-22.csv", "export 2026-12-22 healthcare #364"],
  ["emails_only_leads_AI_365_2026-12-22.csv", "export 2026-12-22 AI #365"],
  ["emails_only_all_leads_2026-12-22.csv", "export 2026-12-22 all"],
  ["leads_Healthcare_133_2026-12-25.csv", "export 2026-12-25 healthcare #133"],
];
for (const [file, label] of csvFiles) {
  const full = path.join(downloads, file);
  if (!fs.existsSync(full)) continue;
  for (const r of parseCsv(fs.readFileSync(full, "utf8"))) {
    const row: Partial<Row> = {
      sourceType: r["Source"],
      niche: r["Niche"],
      name: r["Name"],
      contactName: r["Contact Person"],
      contactRole: r["Contact Role"],
      contactPhone: r["Contact Phone"],
      emailType: r["Email Type"],
      roleTitle: r["Role / Title"] || r["Role/Title"],
      firmName: r["Firm / Company"],
      investorType: r["Investor Type"],
      stages: r["Stages"],
      sectors: r["Sectors"],
      checkSize: r["Check Size"],
      city: r["City"],
      country: r["Country"],
      address: r["Address"],
      phone: r["Phone"],
      email: r["Email"],
      genericEmail: r["Archived Non-Person Email"],
      emailSource: r["Email Source"],
      emailStatus: r["Email Status"],
      emailVerified: r["Email Verified"],
      pitchFormUrl: r["Pitch Form URL"],
      website: r["Website"],
      linkedinUrl: r["LinkedIn URL"],
      twitterUrl: r["Twitter URL"],
      crunchbaseUrl: r["Crunchbase URL"],
      angellistUrl: r["AngelList URL"],
      mapsUrl: r["Profile / Maps URL"],
      bio: r["Bio / Notes"],
      rating: r["Rating"],
      reviewsCount: r["Reviews"],
    };
    addRecovered(row, label, qualityFlags(row));
  }
}

// 4) Current server log saved-lead lines
const logPath = path.join(os.tmpdir(), "opencode", "dev-server.log");
if (fs.existsSync(logPath)) {
  const text = fs.readFileSync(logPath, "utf8");
  const re = /\[lead-debug\] saved id=(\d+) \| name=(.+?) \| firm=(.+?) \| type=(.+?) \| email=(\S+) \| web=(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const row: Partial<Row> = {
      id: Number(m[1]),
      name: m[2],
      firmName: m[3],
      investorType: m[4],
      email: m[5],
      website: m[6],
      sourceType: "logged save",
    };
    addRecovered(row, "server log", qualityFlags(row));
  }
}

const rows = Array.from(map.values()).sort((a, b) => {
  if (a.inLiveDb !== b.inLiveDb) return a.inLiveDb ? -1 : 1;
  return (a.firmName || a.name || "").localeCompare(b.firmName || b.name || "");
});

const header = [
  "Status", "Lead ID", "Session ID", "User ID", "User Email", "Source", "Niche", "Name", "Firm / Company",
  "Contact Person", "Contact Role", "Role / Title", "Investor Type", "Email", "Email Type", "Email Status",
  "Email Verified", "Email Source", "Archived Non-Person Email", "Phone", "Contact Phone", "Website",
  "LinkedIn URL", "Twitter URL", "Crunchbase URL", "AngelList URL", "Maps / Profile URL", "City", "Country",
  "Address", "Stages", "Sectors", "Check Size", "Fund Size", "Acceptance / Geo", "Has Pitch Form", "Pitch Form URL",
  "Bio / Notes", "Rating", "Reviews", "Scraped / Exported", "Quality Flags", "Recovered From",
].map((h) => `"${h}"`).join(",");

function csv(v: unknown): string {
  if (v === null || v === undefined) return '""';
  return `"${String(v).replace(/"/g, '""')}"`;
}

const lines = rows.map((r) => [
  r.inLiveDb ? "live in app" : "recovered",
  r.id ?? "", r.sessionId ?? "", r.userId ?? "", r.userEmail ?? "", r.sourceType ?? "", r.niche ?? "",
  r.name ?? "", r.firmName ?? "", r.contactName ?? "", r.contactRole ?? "", r.roleTitle ?? "",
  r.investorType ?? "", r.email ?? "", r.emailType ?? "", r.emailStatus ?? "", r.emailVerified ?? "",
  r.emailSource ?? "", r.genericEmail ?? "", r.phone ?? "", r.contactPhone ?? "", r.website ?? "",
  r.linkedinUrl ?? "", r.twitterUrl ?? "", r.crunchbaseUrl ?? "", r.angellistUrl ?? "", r.mapsUrl ?? "",
  r.city ?? "", r.country ?? "", r.address ?? "", r.stages ?? "", r.sectors ?? "", r.checkSize ?? "",
  r.fundSize ?? "", r.geoFocus ?? "", r.hasPitchForm ?? "", r.pitchFormUrl ?? "", r.bio ?? "",
  r.rating ?? "", r.reviewsCount ?? "", r.scrapedAt ?? "", Array.from(r.flags).join("; "), Array.from(r.sources).join("; "),
].map(csv).join(","));

const body = "\uFEFF" + [header, ...lines].join("\r\n") + "\r\n";
const outProject = path.join(project, `LeadFinder_ALL_RECOVERED_LEADS_${stamp}.csv`);
const outDesktop = path.join(os.homedir(), "Desktop", `LeadFinder_ALL_RECOVERED_LEADS_${stamp}.csv`);
fs.writeFileSync(outProject, body, "utf8");
fs.writeFileSync(outDesktop, body, "utf8");

const summary = {
  totalUnique: rows.length,
  liveInDb: rows.filter((r) => r.inLiveDb).length,
  recoveredOnly: rows.filter((r) => !r.inLiveDb).length,
  withEmail: rows.filter((r) => r.email && isValidEmail(r.email)).length,
  flagged: rows.filter((r) => r.flags.size > 0).length,
  bySource: Array.from(map.values()).reduce((acc, r) => {
    for (const s of r.sources) acc[s] = (acc[s] || 0) + 1;
    return acc;
  }, {} as Record<string, number>),
  outProject,
  outDesktop,
};
fs.writeFileSync(path.join(project, "LeadFinder_RECOVERY_SUMMARY.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
