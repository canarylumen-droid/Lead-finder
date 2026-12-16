import { COUNTRY_CITIES } from "./client/src/lib/locationData.ts";

/**
 * Scrapes the 19 US states that have ZERO leads (see script/lead-coverage.ts),
 * using the SAME business niches as every existing session — damage
 * restoration (water/fire/mold), plumbing & heating, roofing, commercial
 * cleaning. Cross-session dedup in the scraper skips business+city pairs we
 * already have, so only genuinely new leads are inserted.
 */

const NICHES = [
  // Water / flood restoration
  "Water damage restoration", "Water damage cleanup", "Flood damage restoration",
  "Flood damage repair", "Emergency water removal", "Water damage company",
  // Fire / smoke / soot
  "Fire damage restoration", "Fire damage repair", "Fire damage repair company",
  "Fire cleanup", "Fire and flood restoration", "Fire restoration service",
  "Smoke damage restoration", "Smoke damage repair", "Smoke damage cleanup",
  "Soot removal", "Soot removal service",
  // Mold
  "Mold testing service", "Mold remediation company", "Mold remediation",
  "Mold inspection", "Mold removal", "Black mold specialist", "Black mold removal",
  "Mould remediation", "Mould removal",
  // Plumbing
  "Emergency plumber", "Emergency plumbing", "Plumbing contractor",
  "Plumbing repair", "24 hour plumber", "Drain cleaning",
  "Emergency drain cleaning", "Commercial plumber", "Residential plumbing",
  // Heating / HVAC / boiler
  "HVAC repair", "Furnace repair", "Boiler repair", "Boiler servicing",
  "Heating engineer", "Plumbing and heating engineer",
  "Heating and air conditioning repair", "Heating & cooling",
  // Roofing
  "Roofing contractor", "Roof repair", "Roof replacement", "Emergency roof leak",
  // Cleaning
  "Commercial cleaning", "Commercial cleaning services", "Commercial cleaning company",
];

// States with zero leads today (lead-coverage.ts output).
const MISSING_STATES = [
  "AK","CA","FL","HI","KY","MA","MN","MS","MO","NV","OR","PA","SC","UT","VT",
  "WA","WV","WY","DC",
];

const cityCountryMap: Record<string, string> = {};
let cityCount = 0;
for (const city of COUNTRY_CITIES["USA"] ?? []) {
  const m = city.match(/,\s*([A-Z]{2})$/);
  if (m && MISSING_STATES.includes(m[1])) {
    cityCountryMap[city] = "USA";
    cityCount++;
  }
}

console.log(`Niches: ${NICHES.length}`);
console.log(`Cities in missing states: ${cityCount} (${MISSING_STATES.length} states)`);
console.log(`Total queries: ${NICHES.length * cityCount}`);

const payload = {
  niches: NICHES,
  cities: Object.keys(cityCountryMap),
  cityCountryMap,
  targetVolume: 5000,
  maxReviews: 25,
  includePhone: 1,
};

const res = await fetch("http://localhost:5000/api/sessions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-user-id": "1",
  },
  body: JSON.stringify(payload),
});

const data = await res.json();
if (res.ok) {
  console.log("Scrape launched! Session ID:", data.session?.id);
  console.log("Status:", data.session?.status);
} else {
  console.error("Failed:", JSON.stringify(data));
  process.exit(1);
}
