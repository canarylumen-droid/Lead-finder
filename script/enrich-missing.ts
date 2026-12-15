import { enrichBusinessContact } from "../server/scraper/contact-enricher.js";
import pLimit from "p-limit";

async function main() {
  const all: Array<{ name: string; website: string | null; phone: string | null; email: string | null }> = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`http://localhost:5000/api/sessions/307/leads?page=${page}&limit=100`, {
      headers: { "x-user-id": "1" },
    });
    const data = (await res.json()) as { leads: typeof all };
    all.push(...data.leads);
    if (data.leads.length < 100) break;
  }

  const missing = all.filter((l) => l.website && !l.email);
  const sample = missing.slice(0, 40);
  console.log(`missing=${missing.length} sampling=${sample.length}`);

  const limit = pLimit(6);
  const rows = await Promise.all(
    sample.map((lead) =>
      limit(async () => {
        const started = Date.now();
        const enrichment = await enrichBusinessContact(lead.website, {
          businessName: lead.name,
          businessPhone: lead.phone,
          allowEmailGuess: true,
        }).catch(() => null);
        return {
          business: lead.name,
          website: lead.website,
          ms: Date.now() - started,
          email: enrichment?.email ?? null,
          source: enrichment?.emailSource ?? null,
          name: enrichment?.contactName ?? null,
        };
      }),
    ),
  );

  const got = rows.filter((r) => r.email);
  console.log(`recovered ${got.length}/${rows.length}`);
  console.log(JSON.stringify(rows, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
