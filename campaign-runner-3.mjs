// campaign-runner-3.mjs — gap-filler: niches that landed short of 1k get NEW
// query variants the dedupe has never seen. One at a time, same rules.
const API = "http://localhost:5000";
const USER = "1";
const SESSION_TIMEOUT_MS = 45 * 60_000;

const US_CITIES = [
  "New York, NY", "Brooklyn, NY", "Queens, NY", "Bronx, NY", "Staten Island, NY",
  "Buffalo, NY", "Rochester, NY", "Syracuse, NY", "Albany, NY", "Yonkers, NY",
  "Houston, TX", "San Antonio, TX", "Dallas, TX", "Austin, TX",
  "Fort Worth, TX", "Arlington, TX", "Plano, TX", "Corpus Christi, TX",
  "Chicago, IL", "Aurora, IL", "Joliet, IL", "Naperville, IL",
  "Columbus, OH", "Cleveland, OH", "Cincinnati, OH", "Toledo, OH", "Akron, OH", "Dayton, OH",
  "Newark, NJ", "Jersey City, NJ", "White Plains, NY", "Stamford, CT",
  "El Paso, TX", "Pasadena, TX", "Sugar Land, TX", "Waco, TX", "Killeen, TX", "Laredo, TX", "McAllen, TX",
  "Schaumburg, IL", "Elgin, IL", "Evanston, IL", "Cicero, IL",
  "Springfield, OH", "Youngstown, OH", "Canton, OH", "Lorain, OH",
  "Elyria, OH", "Kettering, OH", "Middletown, OH", "Parma, OH",
];

const UK_CITIES = [
  "London", "Manchester", "Birmingham", "Leeds", "Glasgow",
  "Sheffield", "Liverpool", "Edinburgh", "Nottingham",
  "Croydon", "Watford", "Slough", "Enfield",
  "Salford", "Stockport", "Bolton", "Wigan",
  "Coventry", "Wolverhampton", "Walsall", "Dudley",
  "Bradford", "Wakefield", "Huddersfield", "Halifax",
  "Paisley", "East Kilbride", "Hamilton",
  "Bristol", "Newcastle upon Tyne", "Leicester", "Stoke-on-Trent",
  "Southampton", "Portsmouth", "Reading", "Milton Keynes",
  "Oxford", "Northampton", "Plymouth", "Aberdeen", "Dundee",
];

// Ordered by how far each niche landed short of the 1k target.
const SESSIONS = [
  { label: "UK fire gap (128/1k)", niches: ["fire damage repair", "smoke damage cleanup", "soot removal"], cities: UK_CITIES, country: "UK" },
  { label: "US fire gap (554/1k)", niches: ["fire damage repair", "soot removal"], cities: US_CITIES, country: "USA" },
  { label: "US plumbing gap (534/1k)", niches: ["plumbing contractor", "drain cleaning"], cities: US_CITIES, country: "USA" },
  { label: "US mold gap (877/1k)", niches: ["black mold removal", "mold inspection"], cities: US_CITIES, country: "USA" },
  { label: "UK water gap (941/1k)", niches: ["flood damage repair", "water damage company"], cities: UK_CITIES, country: "UK" },
  { label: "UK plumbing gap (922/1k)", niches: ["plumbing repair", "drain cleaning"], cities: UK_CITIES, country: "UK" },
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
  console.log(`  session ${id} exceeded 45 min — aborting`);
  await api(`/api/sessions/${id}/abort`, { method: "POST" }).catch(() => {});
  await sleep(3000);
  try { const { session } = await api(`/api/sessions/${id}`); return session; } catch { return null; }
}

async function main() {
  const health = await api("/api/health");
  console.log(`server ok (uptime ${Math.round(health.uptime)}s) — ROUND 3 gap-filler: ${SESSIONS.length} sessions\n`);

  let ok = 0, fail = 0, totalLeads = 0, totalEmails = 0;

  for (let i = 0; i < SESSIONS.length; i++) {
    const s = SESSIONS[i];
    const queries = s.niches.length * s.cities.length;
    const target = Math.max(1000, queries * 40);
    console.log(`[${i + 1}/${SESSIONS.length}] ${s.label} — ${queries} queries, target ${target}`);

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
          maxReviews: 50,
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
    if (!final) { fail++; continue; }

    totalLeads += final.leadsCount || 0;
    totalEmails += final.emailCount || 0;
    if (final.status === "completed") ok++;
    else fail++;

    console.log(`  → ${final.status}: +${final.leadsCount} leads, +${final.emailCount} emails | running total ${totalLeads} / ${totalEmails}\n`);
  }

  console.log("===== ROUND 3 DONE =====");
  console.log(`sessions: ${ok} ok, ${fail} failed | new leads: ${totalLeads} | new emails: ${totalEmails}`);
}

main().catch((e) => { console.error("ROUND-3 RUNNER CRASHED:", e); process.exit(1); });
