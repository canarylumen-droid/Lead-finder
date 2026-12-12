// campaign-runner-2.mjs — round-2 volume run: NEW cities + NEW query phrasings
// so the one-row-per-firm dedupe surfaces businesses round 1 never reached.
// Usage: node campaign-runner-2.mjs   (server must be running on :5000)
const API = "http://localhost:5000";
const USER = "1"; // zumorastore@gmail.com
const SESSION_TIMEOUT_MS = 45 * 60_000; // abort a session if it runs over 45 min

// ── Round-1 cities (kept so nearby firms under NEW queries still match) ──────
const US_ROUND1 = [
  "New York, NY", "Brooklyn, NY", "Queens, NY", "Bronx, NY", "Staten Island, NY",
  "Buffalo, NY", "Rochester, NY", "Syracuse, NY", "Albany, NY", "Yonkers, NY",
  "Houston, TX", "San Antonio, TX", "Dallas, TX", "Austin, TX",
  "Fort Worth, TX", "Arlington, TX", "Plano, TX", "Corpus Christi, TX",
  "Chicago, IL", "Aurora, IL", "Joliet, IL", "Naperville, IL",
  "Columbus, OH", "Cleveland, OH", "Cincinnati, OH", "Toledo, OH", "Akron, OH", "Dayton, OH",
];

// Nearby additions around the four focus metros
const US_ROUND2 = [
  // NY metro
  "Newark, NJ", "Jersey City, NJ", "White Plains, NY", "Stamford, CT",
  // Texas
  "El Paso, TX", "Pasadena, TX", "Sugar Land, TX", "Waco, TX", "Killeen, TX", "Laredo, TX", "McAllen, TX",
  // Chicago
  "Schaumburg, IL", "Elgin, IL", "Evanston, IL", "Cicero, IL",
  // Ohio
  "Springfield, OH", "Youngstown, OH", "Canton, OH", "Lorain, OH",
  "Elyria, OH", "Kettering, OH", "Middletown, OH", "Parma, OH",
];

const UK_ROUND1 = [
  "London", "Manchester", "Birmingham", "Leeds", "Glasgow",
  "Sheffield", "Liverpool", "Edinburgh", "Nottingham",
];

// Nearby UK towns around round-1 hubs + extra cold-weather cities
const UK_ROUND2 = [
  // London area
  "Croydon", "Watford", "Slough", "Enfield",
  // Manchester area
  "Salford", "Stockport", "Bolton", "Wigan",
  // Birmingham area
  "Coventry", "Wolverhampton", "Walsall", "Dudley",
  // Leeds area
  "Bradford", "Wakefield", "Huddersfield", "Halifax",
  // Glasgow area
  "Paisley", "East Kilbride", "Hamilton",
  // Other UK cities
  "Bristol", "Newcastle upon Tyne", "Leicester", "Stoke-on-Trent",
  "Southampton", "Portsmouth", "Reading", "Milton Keynes",
  "Oxford", "Northampton", "Plymouth", "Aberdeen", "Dundee",
];

// ── Fresh query phrasings (round 1 already exhausted the originals) ──────────
const US_NICHES = [
  ["flood damage restoration", "water damage cleanup"],
  ["emergency plumbing", "24 hour plumber"],
  ["furnace repair", "heating and air conditioning repair"],
  ["smoke damage restoration", "fire cleanup"],
  ["roofing contractor", "roof replacement"],
  ["mold removal", "commercial cleaning services"],
];

const UK_NICHES = [
  ["flood damage restoration", "water damage cleanup"],
  ["emergency plumbing", "24 hour plumber"],
  ["boiler servicing", "heating engineer"],
  ["smoke damage restoration", "fire cleanup"],
  ["roofing contractor", "roof replacement"],
  ["mould removal", "commercial cleaning services"],
];

const US_CITIES = [...new Set([...US_ROUND1, ...US_ROUND2])];
const UK_CITIES = [...new Set([...UK_ROUND1, ...UK_ROUND2])];

const SESSIONS = [
  ...US_NICHES.map((niches, i) => ({ label: `US ${i + 1}/6 ${niches.join(" + ")}`, niches, cities: US_CITIES, country: "USA" })),
  ...UK_NICHES.map((niches, i) => ({ label: `UK ${i + 1}/6 ${niches.join(" + ")}`, niches, cities: UK_CITIES, country: "UK" })),
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { "content-type": "application/json", "x-user-id": USER, ...(opts.headers || {}) },
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`${opts.method || "GET"} ${path} → ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

async function waitForSession(id, maxMs) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < maxMs) {
    let session;
    try {
      ({ session } = await api(`/api/sessions/${id}`));
    } catch (e) {
      console.log(`  poll error: ${e.message}`);
      await sleep(5000);
      continue;
    }
    const line = `status=${session.status} leads=${session.leadsCount} emails=${session.emailCount}`;
    if (line !== last) { console.log(`  [${new Date().toLocaleTimeString()}] ${line}`); last = line; }
    if (session.status === "completed" || session.status === "failed") return session;
    await sleep(5000);
  }
  console.log(`  session ${id} exceeded ${SESSION_TIMEOUT_MS / 60000} min — aborting`);
  await api(`/api/sessions/${id}/abort`, { method: "POST" }).catch(() => {});
  await sleep(3000);
  try { const { session } = await api(`/api/sessions/${id}`); return session; } catch { return null; }
}

async function main() {
  const health = await api("/api/health");
  console.log(`server ok (uptime ${Math.round(health.uptime)}s) — ROUND 2: ${SESSIONS.length} sessions (expanded cities + fresh queries)\n`);

  let ok = 0, fail = 0, totalLeads = 0, totalEmails = 0;

  for (let i = 0; i < SESSIONS.length; i++) {
    const s = SESSIONS[i];
    const queries = s.niches.length * s.cities.length;
    // Keep ~40 leads of headroom per query so dedupe skips don't starve the session.
    const target = Math.max(1000, queries * 40);
    console.log(`[${i + 1}/${SESSIONS.length}] ${s.label} — ${s.cities.length} cities, ${queries} queries, target ${target}`);

    let session;
    try {
      const created = await api("/api/sessions", {
        method: "POST",
        body: JSON.stringify({
          sourceType: "google_maps",
          niches: s.niches,
          cities: s.cities,
          countries: [s.country],
          cityCountryMap: Object.fromEntries(s.cities.map((c) => [c, s.country])),
          targetVolume: target,
          maxReviews: 50, // user rule: leads must have fewer than 50 reviews
          includePhone: 1,
        }),
      });
      session = created.session;
      console.log(`  started session #${session.id}`);
    } catch (e) {
      console.error(`  LAUNCH FAILED: ${e.message}`);
      fail++;
      continue;
    }

    const final = await waitForSession(session.id, SESSION_TIMEOUT_MS);
    if (!final) { console.error("  no final state — skipping to next"); fail++; continue; }

    totalLeads += final.leadsCount || 0;
    totalEmails += final.emailCount || 0;
    if (final.status === "completed") ok++;
    else { fail++; console.error(`  session failed: ${final.errorMessage || "unknown error"}`); }

    console.log(`  → ${final.status}: +${final.leadsCount} leads, +${final.emailCount} emails | running total ${totalLeads} leads / ${totalEmails} emails\n`);
  }

  console.log("===== ROUND 2 DONE =====");
  console.log(`sessions: ${ok} ok, ${fail} failed | new leads: ${totalLeads} | new emails: ${totalEmails}`);
}

main().catch((e) => { console.error("ROUND-2 RUNNER CRASHED:", e); process.exit(1); });
