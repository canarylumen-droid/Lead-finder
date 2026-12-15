import { enrichBusinessContact } from "../server/scraper/contact-enricher.js";
import {
  extractAllEmailsFromHtml,
  fetchPage,
  findEmailForBusinessDetailed,
} from "../server/scraper/email-finder.js";
import { extractPersonCandidatesFromHtml } from "../server/scraper/person-extractor.js";

const targets = [
  "https://www.falconplumber.co.uk/",
  "https://www.prettyandclean.co.uk/",
  "http://www.peterboroughheatingsolutionsltd.co.uk/",
  "http://www.lc-plumbing.co.uk/",
  "https://heatecoinstalls.co.uk/",
  "http://samfixit.co.uk/",
  "https://repiped.co.uk/",
  "https://hughesheatinguk.co.uk/",
];

async function main() {
  for (const url of targets) {
    const started = Date.now();
    const html = await fetchPage(url, 8000);
    const emails = html ? extractAllEmailsFromHtml(html) : [];
    const people = html
      ? extractPersonCandidatesFromHtml(html, { limit: 5 })
      : [];
    const enrichment = await enrichBusinessContact(url, { allowEmailGuess: true });
    const finder = await findEmailForBusinessDetailed(url, { aggressive: true });
    console.log(JSON.stringify({
      url,
      ms: Date.now() - started,
      htmlLength: html?.length ?? 0,
      emails,
      people: people.map((p) => ({ name: p.name, role: p.role, score: p.score })),
      enrichment,
      finder,
    }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
