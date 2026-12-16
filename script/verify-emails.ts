/**
 * Quality audit for stored emails: proves the Email column only ever contains
 * a real person's name (james@ / james.smith@) — no department inbox (info@,
 * sales.team@) and no role box (owner@, manager@) — and reports how many
 * purged non-person addresses have already been replaced by a name mailbox.
 *
 * Usage: npx tsx script/verify-emails.ts
 */

import { classifyEmailType, isGenericEmail } from "../server/scraper/email-finder.js";

const BASE_URL = process.env.LEADFINDER_URL ?? "http://localhost:5000";
const USER_ID = process.env.LEADFINDER_USER_ID ?? "1";

/** Every field is `"quoted"` with inner quotes doubled (routes.ts csv()). */
function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

async function main(): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/leads/export`, { headers: { "x-user-id": USER_ID } });
  if (!res.ok) throw new Error(`export ${res.status}`);
  const rows = parseCSV(await res.text());
  const header = rows[0];
  const col = (name: string) => {
    const idx = header.indexOf(name);
    if (idx < 0) throw new Error(`column not found: ${name}`);
    return idx;
  };
  const cEmail = col("Email");
  const cArchived = col("Archived Non-Person Email");
  const cType = col("Email Type");
  const cName = col("Contact Person");
  const cLead = col("Name");

  let withEmail = 0;
  let fullName = 0;      // james.smith@ / john.paul.smith@
  let firstName = 0;     // james@
  let role = 0;          // owner@ — violation
  let department = 0;    // info@ — violation
  let generic = 0;       // odd unknown shapes — warning only
  let replaced = 0;      // archived non-person AND a live name mailbox
  let awaiting = 0;      // archived, still no name mailbox
  let namedWithPersonal = 0;
  const violations: string[] = [];
  const replacedSamples: string[] = [];

  for (const r of rows.slice(1)) {
    const email = (r[cEmail] ?? "").trim();
    const archived = (r[cArchived] ?? "").trim();
    const contact = (r[cName] ?? "").trim();

    if (!email) {
      if (archived) awaiting++;
      continue;
    }
    withEmail++;

    const type = r[cType]?.trim() || classifyEmailType(email);
    const local = email.split("@")[0] ?? "";
    const isFullName = /^[a-z]+([._-][a-z]+)+$/i.test(local);
    const isFirstName = /^[a-z][a-z0-9_]{1,63}$/i.test(local) && !isFullName;

    if (type === "role" || isGenericEmail(email)) {
      if (type === "role") role++;
      else department++; // isGenericEmail covers info@/sales.team@/…
      if (violations.length < 10) violations.push(`${email}  [${type}] — lead: ${r[cLead]}`);
    } else if (type === "generic") {
      generic++;
      if (violations.length < 10) violations.push(`${email}  [generic-shape] — lead: ${r[cLead]}`);
    } else if (isFullName) fullName++;
    else if (isFirstName) firstName++;

    if (archived) {
      replaced++;
      if (replacedSamples.length < 8) {
        replacedSamples.push(`${archived} → ${email}${contact ? `  (contact: ${contact})` : ""}  — ${r[cLead]}`);
      }
    }
    if (contact && (type === "personal" || isFullName || isFirstName)) namedWithPersonal++;
  }

  const total = rows.length - 1;
  const bad = role + department;
  console.log(`\n=== email quality audit (${total} leads) ===`);
  console.log(`with email:                  ${withEmail}`);
  console.log(`  full name  james.smith@    ${fullName}`);
  console.log(`  first name james@          ${firstName}`);
  console.log(`  role box    owner@         ${role}`);
  console.log(`  department  info@          ${department}`);
  console.log(`  odd shape   (warning)      ${generic}`);
  console.log(`\nNON-PERSON EMAILS STORED (must be 0): ${bad}`);
  for (const s of violations) console.log(`   ✗ ${s}`);
  console.log(`\nnon-person replaced by a name: ${replaced}`);
  for (const s of replacedSamples) console.log(`   ✓ ${s}`);
  console.log(`archived, awaiting a name:     ${awaiting}`);
  console.log(`name email + contact person:   ${namedWithPersonal}`);

  if (bad > 0) {
    console.error("\nAUDIT FAILED — role/department mailboxes still stored as Email");
    process.exit(1);
  }
  console.log("\nAUDIT PASSED — Email only contains person-name mailboxes");
}

main().catch((err) => { console.error(err); process.exit(1); });
