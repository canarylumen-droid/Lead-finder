/**
 * Backfill contact data for every lead that is still missing it.
 *
 * Drives POST /api/leads/contact-enrich with an id cursor, so the pass is
 * strictly forward-only: no row is ever crawled twice, and the run terminates
 * on its own (processed === 0).
 *
 *   Pass D — every lead without a contact name: one crawl fills the owner
 *            name + role, direct phone, founding year and any name mailbox
 *            the site publishes (covers every row Pass A used to).
 *   Pass C — rows that still have no email (incl. ones whose info@/owner@
 *            was purged): hunt again for a real name mailbox.
 *   Pass B — rows where every crawl came back empty (dead DNS, bot wall,
 *            timeout): one forced retry to catch transient failures.
 *   Names  — no crawl: derive "John Smith" from every stored john.smith@
 *            that still has no Contact Person (names ≈ emails).
 *
 * Usage:
 *   npx tsx script/backfill-contacts.ts            # all passes (D → C → B)
 *   npx tsx script/backfill-contacts.ts --pass d   # one pass only (d|c|b)
 *   npx tsx script/backfill-contacts.ts --batches 3
 */

const BASE_URL = process.env.LEADFINDER_URL ?? "http://localhost:5000";
const USER_ID = process.env.LEADFINDER_USER_ID ?? "1";
const BATCH_SIZE = Math.min(2000, Math.max(10, parseInt(process.env.BACKFILL_BATCH ?? "150", 10) || 150));

interface EnrichResponse {
  processed: number;
  people: number;
  directPhones: number;
  founded: number;
  emails: number;
  lastId: number;
}

const args = process.argv.slice(2);
const onlyPass = (() => {
  const idx = args.indexOf("--pass");
  return idx >= 0 ? (args[idx + 1] ?? "").toLowerCase() : "";
})();
const maxBatches = (() => {
  const idx = args.indexOf("--batches");
  return idx >= 0 ? parseInt(args[idx + 1] ?? "", 10) : Infinity;
})();

async function call(body: Record<string, unknown>): Promise<EnrichResponse> {
  // Retried 3×: a single slow batch can exceed the client's 300s header
  // timeout, and transient network drops must not abort a multi-hour pass.
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/api/leads/contact-enrich`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": USER_ID },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`contact-enrich ${res.status}: ${await res.text()}`);
      return (await res.json()) as EnrichResponse;
    } catch (error) {
      lastError = error as Error;
      console.error(`[backfill] attempt ${attempt}/3 failed — ${lastError.message}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  throw lastError;
}

async function fetchStats(): Promise<Record<string, number>> {
  const res = await fetch(`${BASE_URL}/api/stats`, { headers: { "x-user-id": USER_ID } });
  return (await res.json()) as Record<string, number>;
}

/**
 * Final no-crawl step: derive "John Smith" / "James" from every stored
 * name mailbox that still has no Contact Person. Closes the gap between
 * emails found and people named. Cursor-driven like the crawl passes.
 */
async function deriveNamesFromEmails(): Promise<void> {
  let afterId = 0;
  let scanned = 0;
  let named = 0;
  let calls = 0;
  const started = Date.now();

  for (;;) {
    const res = await fetch(`${BASE_URL}/api/leads/names-from-emails`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user-id": USER_ID },
      body: JSON.stringify({ batchSize: 2000, afterId }),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.error(`[backfill] names-from-emails call failed (${res?.status ?? "network"})`);
      break;
    }
    const result = (await res.json()) as { processed: number; named: number; lastId: number };
    calls++;
    scanned += result.processed;
    named += result.named;
    afterId = result.lastId;
    if (result.processed === 0) break;
  }

  console.log(
    `[backfill] names-from-emails DONE in ${Math.round((Date.now() - started) / 1000)}s | ` +
      `calls=${calls} scanned=${scanned} named=+${named}`,
  );
}

function fmtStats(s: Record<string, number>): string {
  return (
    `leads=${s.totalLeads} emails=${s.totalEmails} names=${s.peopleNamed} ` +
    `phones=${s.directPhones} founded=${s.withFounded} enriched=${s.enriched} ` +
    `missing(name/phone/age)=${s.missingName}/${s.missingPhone}/${s.missingAge}`
  );
}

interface PassOptions {
  label: string;
  /** Extra filter body for each call. */
  body: Record<string, unknown>;
}

async function runPass(opts: PassOptions): Promise<void> {
  let afterId = 0;
  let batches = 0;
  const totals = { processed: 0, people: 0, directPhones: 0, founded: 0, emails: 0 };
  const started = Date.now();

  console.log(`\n[backfill] pass ${opts.label} starting (batch=${BATCH_SIZE})`);

  for (;;) {
    if (batches >= maxBatches) {
      console.log(`[backfill] pass ${opts.label}: stopped at --batches ${maxBatches}`);
      break;
    }

    let result: EnrichResponse | null = null;
    // A dead call (server restarting, network drop) must not abandon the pass:
    // wait and retry the SAME cursor. Only give up after 5 consecutive
    // failures (~2.5 min of downtime) so a real outage still terminates.
    for (let failure = 1; failure <= 5; failure++) {
      try {
        result = await call({ ...opts.body, batchSize: BATCH_SIZE, afterId });
        break;
      } catch (error) {
        console.error(
          `[backfill] pass ${opts.label}: call failed (${failure}/5) — ${(error as Error).message}`,
        );
        if (failure < 5) await new Promise((resolve) => setTimeout(resolve, 30_000));
      }
    }
    if (!result) {
      console.error(`[backfill] pass ${opts.label}: giving up after 5 failures at cursor=${afterId}`);
      break;
    }

    batches++;
    totals.processed += result.processed;
    totals.people += result.people;
    totals.directPhones += result.directPhones;
    totals.founded += result.founded;
    totals.emails += result.emails;
    afterId = result.lastId;

    const elapsed = Math.round((Date.now() - started) / 1000);
    console.log(
      `[backfill] pass ${opts.label} batch ${batches} | +${result.processed} rows ` +
        `(+${result.people} names, +${result.directPhones} phones, +${result.founded} founded, ` +
        `+${result.emails} emails) | cursor=${afterId} | ${elapsed}s`,
    );

    if (result.processed === 0) break;
  }

  const elapsed = Math.round((Date.now() - started) / 1000);
  console.log(
    `[backfill] pass ${opts.label} DONE in ${elapsed}s | batches=${batches} ` +
      `processed=${totals.processed} names=+${totals.people} phones=+${totals.directPhones} ` +
      `founded=+${totals.founded} emails=+${totals.emails}`,
  );
}

async function main(): Promise<void> {
  console.log(`[backfill] target ${BASE_URL} user=${USER_ID}`);
  console.log(`[backfill] before: ${fmtStats(await fetchStats())}`);

  // Pass order: D (name sweep — one crawl fills name+phone+founding+email
  // and covers every row Pass A used to), then C (email leftovers), then B
  // (rows every crawl came back empty on).
  if (onlyPass !== "b" && onlyPass !== "c") {
    await runPass({ label: "D (name sweep)", body: { missing: "contactName", force: true } });
  }
  if (onlyPass !== "b" && onlyPass !== "d") {
    await runPass({ label: "C (email leftovers)", body: { missing: "email", force: true } });
  }
  if (onlyPass !== "d" && onlyPass !== "c") {
    // Rows the first crawl came back empty on — one forced retry each.
    await runPass({ label: "B (empty retry)", body: { missing: "empty", force: true } });
  }

  // Free (no crawl): every stored name mailbox that still lacks a Contact
  // Person gets its name derived — this is what makes names ≈ emails.
  await deriveNamesFromEmails();

  console.log(`[backfill] after:  ${fmtStats(await fetchStats())}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
