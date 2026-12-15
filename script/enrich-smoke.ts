import { enrichBusinessContact } from "../server/scraper/contact-enricher.js";
import pLimit from "p-limit";

async function main() {
  const res = await fetch("http://localhost:5000/api/sessions/307/leads?page=1&limit=80", {
    headers: { "x-user-id": "1" },
  });
  const data = (await res.json()) as {
    leads: Array<{ name: string; website: string | null; phone: string | null }>;
  };
  const leads = data.leads.filter((lead) => lead.website).slice(0, 12);

  const limit = pLimit(3);
  const jobs = leads.map((lead) =>
    limit(async () => {
      const started = Date.now();
      const enrichment = await enrichBusinessContact(lead.website, {
        businessName: lead.name,
        businessPhone: lead.phone,
      });
      return {
        business: lead.name,
        website: lead.website,
        ms: Date.now() - started,
        ...enrichment,
      };
    }),
  );
  const rows = await Promise.all(jobs);

  console.log(JSON.stringify(rows, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
