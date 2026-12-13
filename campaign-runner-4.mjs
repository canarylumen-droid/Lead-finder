// campaign-runner-4.mjs — final gap wave: niches short of 1k are saturated in
// existing cities (dedupe returned 0), so this targets TOWNS/CITIES NEVER
// SCRAPED BEFORE with fresh query phrasings.
const API = "http://localhost:5000";
const USER = "1";
const SESSION_TIMEOUT_MS = 45 * 60_000;

// US cities not in rounds 1-3 (those covered NY metro, TX, Chicago, OH, NJ, CT, IL suburbs).
const US_NEW = [
  "Indianapolis, IN", "Fort Wayne, IN", "Milwaukee, WI", "Madison, WI",
  "Grand Rapids, MI", "Lansing, MI", "Detroit, MI",
  "Charlotte, NC", "Raleigh, NC", "Greensboro, NC", "Durham, NC",
  "Knoxville, TN", "Chattanooga, TN", "Memphis, TN", "Nashville, TN",
  "Baltimore, MD", "Richmond, VA", "Norfolk, VA", "Virginia Beach, VA",
  "Atlanta, GA", "Augusta, GA",
  "Birmingham, AL", "Mobile, AL", "Little Rock, AR", "Baton Rouge, LA",
  "New Orleans, LA", "Oklahoma City, OK", "Tulsa, OK", "Wichita, KS",
  "Omaha, NE", "Des Moines, IA", "Sioux Falls, SD", "Fargo, ND",
  "Colorado Springs, CO", "Albuquerque, NM", "Tucson, AZ", "Boise, ID",
  "Billings, MT", "Providence, RI", "Manchester, NH", "Portland, ME",
  "Hartford, CT", "Wilmington, DE",
];

// UK towns never used (rounds 1-3 covered the 9 majors + 32 larger towns).
const UK_NEW = [
  "York", "Harrogate", "Norwich", "Cambridge", "Ipswich",
  "Exeter", "Truro", "Bath", "Swindon", "Gloucester",
  "Cheltenham", "Derby", "Lincoln", "Canterbury", "Maidstone",
  "Crawley", "Worthing", "Eastbourne", "Hastings", "Bournemouth",
  "Poole", "Salisbury", "Winchester", "Swansea", "Cardiff",
  "Newport", "Wrexham", "Chester", "Preston", "Blackpool",
  "Lancaster", "Carlisle", "Inverness", "Perth", "Stirling",
  "Ayr", "Motherwell", "Belfast", "Lisburn", "Craigavon",
  "Londonderry", "Bangor", "Peterborough", "Southend-on-Sea", "Colchester",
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

const SESSIONS = [
  { label: "UK fire FINAL gap (238/1k) — 45 new towns", niches: ["fire damage repair company", "fire and flood restoration", "soot removal service", "smoke damage repair", "post fire cleaning"], cities: UK_NEW, country: "UK" },
  { label: "US fire FINAL gap (714/1k) — new cities", niches: ["fire damage repair company", "fire restoration service", "post fire cleaning"], cities: US_NEW, country: "USA" },
  { label: "US mold FINAL gap (877/1k) — new cities", niches: ["mold testing service", "black mold specialist", "mold remediation company"], cities: US_NEW, country: "USA" },
  { label: "UK plumbing FINAL gap (922/1k) — new towns", niches: ["emergency drain cleaning", "24 hour emergency plumber", "plumbing and heating engineer"], cities: UK_NEW, country: "UK" },
];

async function main() {
  const health = await api("/api/health");
  console.log(`server ok (uptime ${Math.round(health.uptime)}s) — ROUND 4 final gap wave: ${SESSIONS.length} sessions\n`);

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

  console.log("===== ROUND 4 DONE =====");
  console.log(`sessions: ${ok} ok, ${fail} failed | new leads: ${totalLeads} | new emails: ${totalEmails}`);
}

main().catch((e) => { console.error("ROUND-4 RUNNER CRASHED:", e); process.exit(1); });
