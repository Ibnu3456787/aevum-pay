// Visual check for Aevum Pay: screenshots of each main page, desktop + ~390px mobile.
// Usage: node shots.mjs [baseUrl] [outDir]
// Requires: playwright-core (npm i playwright-core) — uses the cached Playwright chromium.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const OUT = process.argv[3] ?? "./shots";
mkdirSync(OUT, { recursive: true });

const PAGES = [
  { path: "/", name: "home" },
  { path: "/dashboard", name: "dashboard" },
  { path: "/invoices", name: "invoices" },
  { path: "/invoices/new", name: "new-invoice" },
  { path: "/pay/0xa279197a1d7a4b7398aa0248e95b8fcc6cdfb43220ade05d01add9c5468ea097", name: "pay-open" },
  { path: "/receipts/0xe249dffb1ca026482cfd3d0c9d72d94903b7b0e8467011fd317750b84fc46553", name: "receipt-paid" },
  { path: "/agents", name: "agents" },
  { path: "/activity", name: "activity" },
  { path: "/docs", name: "docs" },
];

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,
  args: ["--no-sandbox"],
});

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  for (const p of PAGES) {
    const url = `${BASE}${p.path}`;
    try {
      await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${OUT}/${p.name}-${vp.name}.png`, fullPage: true });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      console.log(`${vp.name} ${p.path} -> ok, horizontalOverflow=${overflow}px, errors=${errors.length}`);
      if (errors.length) console.log("  " + errors.join("\n  "));
      errors.length = 0;
    } catch (e) {
      console.log(`${vp.name} ${p.path} -> FAILED: ${e.message}`);
    }
  }
  await ctx.close();
}
await browser.close();
console.log("done");
