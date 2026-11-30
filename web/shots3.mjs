import { chromium } from "playwright-core";
const exe = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const browser = await chromium.launch({ executablePath: exe });
const pages = [
  ["/pay/0xa279197a1d7a4b7398aa0248e95b8fcc6cdfb43220ade05d01add9c5468ea097", "pay-open-desktop"],
];
for (const [path, name] of pages) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("WebSocket")) errors.push("console: " + m.text()); });
  await page.goto("http://127.0.0.1:3001" + path, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(2500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `./shots/${name}.png`, fullPage: true });
  console.log(`desktop ${path} -> ok, horizontalOverflow=${overflow}px, errors=${errors.length}`);
  errors.slice(0, 3).forEach((e) => console.log("  " + e));
  await page.close();
}
await browser.close();
