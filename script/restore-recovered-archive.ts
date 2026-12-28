/**
 * Restore the recovered (deleted-only) rows into a clearly-labelled archive
 * session for the main local account (user id 1, test@leadfinder.local).
 * Server must be stopped while this runs (PGlite is single-process).
 *
 * Usage: node node_modules/tsx/dist/cli.mjs script/restore-recovered-archive.ts [userId]
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db, closeDatabase } from "../server/db.js";
import { leads, scrapeSessions } from "../shared/schema.js";

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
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
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.replace(/^\uFEFF/, "").trim());
  return rows.slice(1).filter((r) => r.some((c) => c.trim())).map((r) => {
    const o: Record<string, string> = {};
    header.forEach((h, i) => { o[h] = (r[i] ?? "").trim(); });
    return o;
  });
}

const userId = Number(process.argv[2] || 1);
const csvPath = path.resolve(process.cwd(), "LeadFinder_ALL_RECOVERED_LEADS_2026-12-28.csv");
if (!fs.existsSync(csvPath)) throw new Error(`Missing ${csvPath}`);
const rows = parseCsv(fs.readFileSync(csvPath, "utf8")).filter((r) => r["Status"] === "recovered");
if (rows.length === 0) throw new Error("No recovered rows found");

const now = new Date();
const insertedSession = await db.insert(scrapeSessions).values({
  userId,
  sourceType: "web_investors",
  niches: JSON.stringify(["Recovered archive — Dec 2026"]),
  cities: JSON.stringify(["Global"]),
  country: JSON.stringify(["Global"]),
  maxReviews: 0,
  targetVolume: rows.length,
  includePhone: 0,
  configJson: JSON.stringify({
    recovered: true,
    recoveredAt: now.toISOString(),
    platforms: ["web"],
    note: "Archive of previously deleted leads recovered from local exports and the deleted dashboard page.",
  }),
  status: "completed",
  leadsCount: 0,
  emailCount: 0,
  startedAt: now,
  completedAt: now,
}).returning({ id: scrapeSessions.id });
const sessionId = insertedSession[0].id;

const seen = new Set<string>();
const values = [];
for (const r of rows) {
  const email = (r["Email"] || "").toLowerCase();
  const name = r["Name"] || r["Firm / Company"] || email.split("@")[0] || "Recovered lead";
  const key = `${name.toLowerCase()}|${email}`;
  if (seen.has(key)) continue;
  seen.add(key);
  values.push({
    sessionId,
    userId,
    sourceType: "web_investors",
    niche: "Recovered archive",
    city: r["City"] || "Global",
    country: r["Country"] || "Global",
    name,
    phone: r["Phone"] || null,
    website: r["Website"] || null,
    email: email || null,
    emailVerified: /^(yes|1|true)$/i.test(r["Email Verified"] || "") ? 1 : 0,
    emailSource: r["Email Source"] || "recovered",
    emailStatus: r["Email Status"] || null,
    emailType: r["Email Type"] || null,
    genericEmail: r["Archived Non-Person Email"] || null,
    contactName: r["Contact Person"] || null,
    contactRole: r["Contact Role"] || null,
    contactPhone: r["Contact Phone"] || null,
    pitchFormUrl: r["Pitch Form URL"] || null,
    hasPitchForm: /^(yes|1|true)$/i.test(r["Has Pitch Form"] || "") ? 1 : 0,
    roleTitle: r["Role / Title"] || null,
    firmName: r["Firm / Company"] || null,
    linkedinUrl: r["LinkedIn URL"] || null,
    twitterUrl: r["Twitter URL"] || null,
    crunchbaseUrl: r["Crunchbase URL"] || null,
    angellistUrl: r["AngelList URL"] || null,
    investorType: r["Investor Type"] || null,
    stages: r["Stages"] || null,
    sectors: r["Sectors"] || null,
    checkSize: r["Check Size"] || null,
    fundSize: r["Fund Size"] || null,
    bio: `[Recovered archive] ${r["Bio / Notes"] || ""}`.trim(),
    geoFocus: r["Acceptance / Geo"] || null,
    mapsUrl: r["Maps / Profile URL"] || null,
    address: r["Address"] || null,
  });
}

let inserted = 0;
for (let i = 0; i < values.length; i += 50) {
  const batch = values.slice(i, i + 50);
  const out = await db.insert(leads).values(batch).onConflictDoNothing().returning({ id: leads.id });
  inserted += out.length;
}

const insertedWithEmail = Math.min(inserted, values.filter((v) => Boolean(v.email)).length);
await db.update(scrapeSessions).set({ leadsCount: inserted, emailCount: insertedWithEmail }).where(eq(scrapeSessions.id, sessionId));

console.log(JSON.stringify({ userId, sessionId, recoveredRows: rows.length, inserted, insertedWithEmail }, null, 2));
await closeDatabase();
process.exit(0);
