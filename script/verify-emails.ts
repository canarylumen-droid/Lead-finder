/**
 * Quality audit for stored emails under the KEEP RULE:
 *   an address in Email survives only if it is a real person's name mailbox
 *   (james@ / james.smith@) OR it belongs to the lead's own website domain
 *   (the info@/office@ printed on their site). Everything else — directory
 *   addresses, off-domain generic boxes — must be gone.
 *
 * Reports the split (personal vs site-corporate), fails on any violation,
 * and shows how many archived addresses were restored.
 *
 * Usage: npx tsx script/verify-emails.ts
 */

import { classifyEmailType, isRelatedDomain } from "../server/scraper/email-finder.js";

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

function domainOf(addr: string): string | null {
  return addr.split("@")[1]?.toLowerCase() ?? null;
}

function siteDomainOf(website: string): string | null {
  if (!website) return null;
  try {
    return new URL(website.includes("://") ? website : `https://${website}`).hostname;
  } catch {
    return null;
  }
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
  const cWebsite = col("Website");
  const cName = col("Contact Person");
  const cLead = col("Name");

  let withEmail = 0;
  let personal = 0;     // james.smith@ / james@
  let siteCorporate =   // info@theirsite.com — allowed, from their site
    0;
  let violations = 0;
  let archivedKept = 0; // archive still holds an address (second site mailbox)
  let noEmail = 0;
  let namedWithPersonal = 0;
  const samples: string[] = [];

  for (const r of rows.slice(1)) {
    const email = (r[cEmail] ?? "").trim();
    const archived = (r[cArchived] ?? "").trim();
    const website = (r[cWebsite] ?? "").trim();
    const contact = (r[cName] ?? "").trim();

    if (archived) archivedKept++;
    if (!email) {
      noEmail++;
      continue;
    }
    withEmail++;

    const type = classifyEmailType(email);
    const isPersonal = type === "personal";
    const isRole = type === "role";
    const isSite = isRelatedDomain(domainOf(email), siteDomainOf(website));

    if (isRole) {
      violations++;
      if (samples.length < 10) {
        samples.push(`${email}  [role — owner@/manager@] — lead: ${r[cLead]}`);
      }
    } else if (isPersonal) {
      personal++;
      if (contact) namedWithPersonal++;
    } else if (isSite) {
      siteCorporate++;
    } else {
      violations++;
      if (samples.length < 10) {
        samples.push(`${email}  [${type}] — lead: ${r[cLead]} (site: ${website || "none"})`);
      }
    }
  }

  const total = rows.length - 1;
  console.log(`\n=== email quality audit (${total} leads) ===`);
  console.log(`with email:                  ${withEmail}`);
  console.log(`  personal name mailbox      ${personal}`);
  console.log(`  from their own site        ${siteCorporate}`);
  console.log(`  no email                   ${noEmail}`);
  console.log(`archived (extra site addr):  ${archivedKept}`);
  console.log(`personal email + contact:    ${namedWithPersonal}`);
  console.log(`\nKEEP-RULE VIOLATIONS (must be 0): ${violations}`);
  for (const s of samples) console.log(`   ✗ ${s}`);

  if (violations > 0) {
    console.error("\nAUDIT FAILED — off-site non-person emails still stored");
    process.exit(1);
  }
  console.log("\nAUDIT PASSED — every stored email is a person or from their own site");
}

main().catch((err) => { console.error(err); process.exit(1); });
