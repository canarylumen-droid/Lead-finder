/**
 * Coverage report: which US states / cities / niches the stored leads span,
 * and where the gaps are — used to decide which states to scrape next.
 *
 * Usage: npx tsx script/lead-coverage.ts
 */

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

const ALL_STATES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA",
  "KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ",
  "NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT",
  "VA","WA","WV","WI","WY","DC",
];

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
  const cCity = col("City");
  const cCountry = col("Country");
  const cNiche = col("Niche");

  const byState = new Map<string, number>();
  const byNiche = new Map<string, number>();
  const byCountry = new Map<string, number>();
  const usNoState = new Set<string>();
  let usTotal = 0;

  for (const r of rows.slice(1)) {
    const city = (r[cCity] ?? "").trim();
    const country = (r[cCountry] ?? "").trim();
    const niche = (r[cNiche] ?? "").trim();
    byCountry.set(country, (byCountry.get(country) ?? 0) + 1);
    if (niche) byNiche.set(niche, (byNiche.get(niche) ?? 0) + 1);
    if (country !== "USA") continue;
    usTotal++;
    const m = city.match(/,\s*([A-Z]{2})$/);
    if (m) byState.set(m[1], (byState.get(m[1]) ?? 0) + 1);
    else usNoState.add(city || "(empty)");
  }

  const missing = ALL_STATES.filter((s) => !byState.has(s));
  const sorted = [...byState.entries()].sort((a, b) => b[1] - a[1]);

  console.log(`\n=== lead coverage ===`);
  console.log(`total leads: ${rows.length - 1}`);
  console.log(`countries:   ${[...byCountry.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  console.log(`\nUSA leads: ${usTotal} across ${byState.size}/${ALL_STATES.length} states`);
  console.log(`per state: ${sorted.map(([k, v]) => `${k}=${v}`).join(" ")}`);
  if (missing.length) console.log(`\nMISSING states (${missing.length}): ${missing.join(", ")}`);
  else console.log(`\nall ${ALL_STATES.length} states represented`);
  if (usNoState.size) {
    console.log(`\nUSA rows without a state suffix (${usNoState.size} distinct):`);
    console.log(`  ${[...usNoState].slice(0, 15).join(" | ")}`);
  }
  console.log(`\nniches (${byNiche.size}):`);
  for (const [k, v] of [...byNiche.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${v.toString().padStart(5)}  ${k}`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
