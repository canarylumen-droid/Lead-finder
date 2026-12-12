// campaign-runner.mjs — 12-session US+UK restoration campaign, run ONE at a time.
// Usage: node campaign-runner.mjs   (server must be running on :5000)
const API = "http://localhost:5000";
const USER = "1"; // zumorastore@gmail.com
const TARGET = 1000;
const SESSION_TIMEOUT_MS = 45 * 60_000; // abort a session if it runs over 45 min

const US_CITIES = [
  // New York
  "New York, NY", "Brooklyn, NY", "Queens, NY", "Bronx, NY", "Staten Island, NY",
  "Buffalo, NY", "Rochester, NY", "Syracuse, NY", "Albany, NY", "Yonkers, NY",
  // Texas
  "Houston, TX", "San Antonio, TX", "Dallas, TX", "Austin, TX",
  "Fort Worth, TX", "Arlington, TX", "Plano, TX", "Corpus Christi, TX",
  // Chicago
  "Chicago, IL", "Aurora, IL", "Joliet, IL", "Naperville, IL",
  // Ohio
  "Columbus, OH", "Cleveland, OH", "Cincinnati, OH", "Toledo, OH", "Akron, OH", "Dayton, OH",
];

const UK_CITIES = [
  "London", "Manchester", "Birmingham", "Leeds", "Glasgow",
  "Sheffield", "Liverpool", "Edinburgh", "Nottingham",
];

// Priority order = user's ranking (earlier sessions claim overlapping businesses first).
const US_NICHES = [
  ["water damage restoration"],
  ["emergency plumber"],
  ["HVAC repair"],            // US term
  ["fire damage restoration"],
  ["roof repair"],
  ["mold remediation", "commercial cleaning"], // US spelling
];

const UK_NICHES = [
  ["water damage restoration"],
  ["emergency plumber"],
  ["boiler repair"],          // UK equivalent of HVAC/furnace
  ["fire damage restoration"],
  ["roof repair"],
  ["mould remediation", "commercial cleaning"], // UK spelling
];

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
  console.log(`server ok (uptime ${Math.round(health.uptime)}s) — starting ${SESSIONS.length}-session campaign, target ${TARGET}/session\n`);

  let ok = 0, fail = 0, totalLeads = 0, totalEmails = 0;

  for (let i = 0; i < SESSIONS.length; i++) {
    const s = SESSIONS[i];
    console.log(`[${i + 1}/${SESSIONS.length}] ${s.label} — ${s.cities.length} cities`);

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
          targetVolume: TARGET,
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

  console.log("===== CAMPAIGN DONE =====");
  console.log(`sessions: ${ok} ok, ${fail} failed | leads: ${totalLeads} | emails: ${totalEmails}`);
}

main().catch((e) => { console.error("CAMPAIGN RUNNER CRASHED:", e); process.exit(1); });
