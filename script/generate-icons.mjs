#!/usr/bin/env node
/**
 * Render client/public/favicon.svg into the PNG app icons used by browsers,
 * iOS (apple-touch-icon) and the PWA manifest.
 *
 * Usage: node script/generate-icons.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-chromium";

const root = process.cwd();
const svgPath = path.join(root, "client", "public", "favicon.svg");
const svg = fs.readFileSync(svgPath, "utf8");
const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const targets = [
  ["icon-32.png", 32],
  ["apple-touch-icon.png", 180],
  ["icon-192.png", 192],
  ["icon-512.png", 512],
];

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 });
  for (const [name, size] of targets) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style></head><body><img src="${dataUri}"></body></html>`,
      { waitUntil: "load" },
    );
    await page.screenshot({
      path: path.join(root, "client", "public", name),
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    console.log(`wrote client/public/${name} (${size}x${size})`);
  }
} finally {
  await browser.close();
}
