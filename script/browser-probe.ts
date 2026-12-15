import { chromium } from "playwright-chromium";

const targets = [
  "https://hughesheatinguk.co.uk/",
  "https://sp-plumbing.co.uk/",
  "http://www.belfastdrains.com/",
  "http://dynoni.net/",
  "https://www.fixflowemergencyplumberlivingstone.co.uk/",
  "http://www.barriepaxtonplumbing.co.uk/",
  "http://plumbinglewisham.co.uk/",
];

async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  try {
    for (const url of targets) {
      const started = Date.now();
      let result: string;
      try {
        const context = await browser.newContext({
          userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          viewport: { width: 1280, height: 900 },
          locale: "en-US",
        });
        const page = await context.newPage();
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
        await page.waitForTimeout(800);
        const html = await page.content();
        result = `status=${response?.status()} len=${html.length}`;
        await context.close();
      } catch (e) {
        result = `ERR ${(e as Error).message.slice(0, 120)}`;
      }
      console.log(JSON.stringify({ url, ms: Date.now() - started, result }));
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
