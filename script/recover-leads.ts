/**
 * One-off recovery/audit export.
 * Opens the embedded PGlite database directly (server must be stopped),
 * dumps every table that matters and writes a single CSV with all leads.
 */
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, closeDatabase } from "../server/db.js";
import { leads, scrapeSessions, users } from "../shared/schema.js";

function csv(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

const allUsers = await db.select().from(users);
const allSessions = await db.select().from(scrapeSessions);
const allLeads = await db.select().from(leads);
const sessionById = new Map(allSessions.map((s) => [s.id, s]));
const userById = new Map(allUsers.map((u) => [u.id, u]));

const outDir = path.resolve(process.cwd());
const stamp = new Date().toISOString().slice(0, 10);
const jsonPath = path.join(outDir, `leads_db_dump_${stamp}.json`);
const csvPath = path.join(outDir, `ALL_LEADS_recovered_${stamp}.csv`);

fs.writeFileSync(jsonPath, JSON.stringify({ users: allUsers, sessions: allSessions, leads: allLeads }, null, 2));

const header = [
  "Lead ID", "Session ID", "User ID", "User Email", "Source", "Niche", "Name", "Firm / Company",
  "Contact Person", "Contact Role", "Role / Title", "Investor Type", "Email", "Email Type", "Email Status",
  "Email Verified", "Email Source", "Archived Non-Person Email", "Phone", "Contact Phone", "Website",
  "LinkedIn URL", "Twitter URL", "Crunchbase URL", "AngelList URL", "Maps / Profile URL",
  "City", "Country", "Address", "Stages", "Sectors", "Check Size", "Fund Size", "Geo Focus",
  "Has Pitch Form", "Pitch Form URL", "Bio / Notes", "Rating", "Reviews", "Scraped At",
].map(csv).join(",");

const rows = allLeads
  .slice()
  .sort((a, b) => a.id - b.id)
  .map((l) => {
    const s = sessionById.get(l.sessionId);
    return [
      l.id, l.sessionId, l.userId, userById.get(l.userId)?.email ?? "", l.sourceType, l.niche, l.name,
      l.firmName, l.contactName, l.contactRole, l.roleTitle, l.investorType, l.email, l.emailType,
      l.emailStatus, l.emailVerified, l.emailSource, l.genericEmail, l.phone, l.contactPhone, l.website,
      l.linkedinUrl, l.twitterUrl, l.crunchbaseUrl, l.angellistUrl, l.mapsUrl, l.city, l.country,
      l.address, l.stages, l.sectors, l.checkSize, l.fundSize, l.geoFocus, l.hasPitchForm,
      l.pitchFormUrl, l.bio, l.rating, l.reviewsCount, l.scrapedAt?.toISOString?.() ?? s?.startedAt?.toISOString?.() ?? "",
    ].map(csv).join(",");
  });

fs.writeFileSync(csvPath, [header, ...rows].join("\r\n"), "utf8");

const stats: any = await db.execute(sql`
  select relname, n_live_tup, n_dead_tup, last_vacuum, last_autovacuum
  from pg_stat_user_tables order by relname
`);

console.log(JSON.stringify({
  users: allUsers.length,
  sessions: allSessions.length,
  leads: allLeads.length,
  leadsWithEmail: allLeads.filter((l) => l.email).length,
  distinctEmails: new Set(allLeads.map((l) => l.email?.toLowerCase()).filter(Boolean)).size,
  distinctFirms: new Set(allLeads.map((l) => l.firmName?.toLowerCase()).filter(Boolean)).size,
  byUser: allUsers.map((u) => ({
    id: u.id,
    email: u.email,
    leads: allLeads.filter((l) => l.userId === u.id).length,
    sessions: allSessions.filter((s) => s.userId === u.id).length,
  })),
  jsonPath,
  csvPath,
  deadTuples: (stats.rows ?? stats),
}, null, 2));

await closeDatabase();
process.exit(0);
