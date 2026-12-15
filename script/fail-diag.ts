import { fetchPage, extractAllEmailsFromHtml, isFreeMailDomain } from "../server/scraper/email-finder.js";
import { promises as dns } from "dns";

const targets = [
  "https://hughesheatinguk.co.uk/",
  "https://www.helpinghandsplumbing.co.uk/",
  "http://ablegasemergencyplumberleigh-on-sea.co.uk/",
  "http://www.belfastdrains.com/",
  "http://dynoni.net/",
  "https://www.fixflowemergencyplumberlivingstone.co.uk/",
  "http://www.barriepaxtonplumbing.co.uk/",
  "http://drainage-east-london.co.uk/homerton",
  "https://quickdrainclear.com/",
  "http://www.totalplumbing.solutions/",
  "https://www.thamesheatingandplumbing.co.uk/",
  "https://www.jphplumbingandbathrooms.co.uk/",
  "https://omemergency.co.uk/",
  "http://www.greatyarmouthheateremergencyplumber.co.uk/",
  "http://plumbinglewisham.co.uk/",
  "https://www.drainservicesltd.co.uk/",
  "https://www.niplumbingservices.co.uk/",
  "https://atlasdrainagecompanysouthendonsea.blogspot.com/",
  "https://sp-plumbing.co.uk/",
  "http://www.peninsulaplumbingheating.co.uk/",
];

async function probeStatus(url: string): Promise<string> {
  try {
    const r = await fetch(url, {
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" },
    });
    const t = await r.text();
    return `${r.status} len=${t.length}`;
  } catch (e) {
    return `ERR ${(e as Error).message}`;
  }
}

async function main() {
  for (const url of targets) {
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    let mx = "-";
    try { mx = (await dns.resolveMx(host)).map((m) => m.exchange).join(",") || "NONE"; } catch { mx = "ERR"; }

    const html = await fetchPage(url, 6000);
    const emails = html ? extractAllEmailsFromHtml(html) : [];
    const status = await probeStatus(url);
    const usable = emails.filter((e) => {
      const d = e.split("@")[1] ?? "";
      return d === host || d.endsWith(`.${host}`) || isFreeMailDomain(d);
    });

    console.log(JSON.stringify({ url, status, htmlLen: html?.length ?? 0, mx, emails, usable }));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
