#!/usr/bin/env node
/**
 * Keep a target session moving until it reaches its target.
 * - Never creates a new session (no duplicates).
 * - If the current run stops early, calls POST /api/sessions/:id/continue
 *   with a fresh keyword batch; existing leads stay in place and are counted.
 *
 * Usage: SESSION_ID=596 USER_ID=1 TARGET=1000 node script/keep-session-alive.mjs
 */
const sessionId = Number(process.env.SESSION_ID || 596);
const userId = Number(process.env.USER_ID || 1);
const target = Number(process.env.TARGET || 1000);
const base = process.env.APP_URL || "http://localhost:5000";
const headers = { "content-type": "application/json", "x-user-id": String(userId) };
const TYPES = ["VC Firm", "Angel Investor", "Micro VC", "Seed Fund", "Family Office", "Accelerator", "Corporate VC", "Syndicate", "Growth Equity"];
const STAGES = ["Pre-Seed", "Seed"];
const PLATFORMS = ["web", "linkedin", "twitter"];

const batches = [
  [
    "Healthcare", "medical imaging", "radiology", "clinical AI", "healthtech", "digital health",
    "medical devices", "diagnostics", "MedTech", "AI healthcare", "biotech", "life sciences",
    "artificial intelligence", "machine learning", "computer vision", "digital pathology",
    "precision medicine", "healthcare IT", "SaaS", "enterprise software", "deep tech",
    "data infrastructure", "cybersecurity", "drug discovery",
  ],
  [
    "healthcare services", "health insurance", "population health", "care coordination",
    "remote patient monitoring", "medical billing", "revenue cycle", "EHR", "EMR",
    "clinical workflows", "hospital IT", "imaging centers", "radiologists", "medical imaging AI",
    "nuclear medicine", "mammography", "CT", "MRI", "ultrasound", "endoscopy", "retina",
    "digital therapeutics", "biomarkers", "companion diagnostics", "lab automation",
    "point of care", "drug delivery", "medical supplies", "orthopedics", "dermatology",
    "gastroenterology", "pulmonology", "pediatrics", "women's health", "medical robotics",
    "surgical robotics", "genomics", "precision oncology", "oncology", "cardiology",
    "ophthalmology", "neurology", "mental health", "telehealth", "wearables", "clinical trials",
  ],
  [
    "AI", "artificial intelligence", "machine learning", "SaaS", "enterprise software",
    "B2B software", "developer tools", "data infrastructure", "cybersecurity", "cloud",
    "deep tech", "robotics", "computer vision", "fintech", "climate tech", "consumer",
    "marketplace", "digital health", "healthtech", "medical devices", "biotech",
  ],
  [
    "venture capital", "seed fund", "angel network", "family office", "corporate venture",
    "micro VC", "growth equity", "pre-seed", "seed", "healthcare investors",
    "healthtech investors", "medtech investors", "AI investors", "impact investors",
  ],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let batch = 0;
let lastLog = 0;
let continueCount = 0;

async function getSession() {
  const res = await fetch(`${base}/api/sessions/${sessionId}`, { headers });
  if (!res.ok) throw new Error(`GET session ${res.status}`);
  return (await res.json()).session;
}

async function getSessionWebsites() {
  const origins = new Set();
  for (let page = 1; page <= 20; page++) {
    try {
      const res = await fetch(`${base}/api/sessions/${sessionId}/leads?page=${page}&limit=100`, { headers });
      if (!res.ok) break;
      const data = await res.json();
      const rows = data.leads || [];
      for (const row of rows) {
        const w = (row.website || "").trim();
        if (!w) continue;
        try { origins.add(new URL(w.startsWith("http") ? w : `https://${w}`).origin); } catch {}
      }
      if (rows.length === 0 || page * 100 >= (data.total || 0)) break;
    } catch { break; }
  }
  return Array.from(origins);
}

async function keepAlive() {
  for (let attempt = 0; attempt < 10_000; attempt++) {
    let s;
    try {
      s = await getSession();
    } catch (err) {
      console.log(`[keeper] API not ready: ${err.message}`);
      await sleep(10_000);
      continue;
    }
    const now = Date.now();
    if (s.status === "running") {
      if (now - lastLog > 5 * 60_000) {
        lastLog = now;
        console.log(`[keeper] session=${sessionId} running ${s.leadsCount}/${target} (${s.emailCount} emails)`);
      }
      await sleep(20_000);
      continue;
    }
    if (s.leadsCount >= target) {
      console.log(`[keeper] target reached ${s.leadsCount}/${target}; stopping.`);
      return;
    }
    const niches = batches[batch % batches.length];
    batch++;
    const firmUrls = await getSessionWebsites();
    console.log(`[keeper] session stopped at ${s.leadsCount}/${target}; continuing with batch ${batch} (${niches.length} keywords, ${firmUrls.length} known sites)`);
    try {
      const res = await fetch(`${base}/api/sessions/${sessionId}/continue`, {
        method: "POST",
        headers,
        body: JSON.stringify({ targetVolume: target, niches, firmUrls, investorTypes: TYPES, stages: STAGES, platforms: PLATFORMS }),
      });
      const data = await res.json();
      if (!res.ok) {
        console.log(`[keeper] continue failed ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
      } else {
        continueCount++;
        console.log(`[keeper] continued: status=${data.session?.status} leads=${data.session?.leadsCount}/${target}`);
      }
    } catch (err) {
      console.log(`[keeper] continue error: ${err.message}`);
    }
    await sleep(15_000);
  }
  console.log(`[keeper] gave up after ${continueCount} continuations.`);
}

await keepAlive();
