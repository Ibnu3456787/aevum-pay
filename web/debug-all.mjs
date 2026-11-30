import { chromium } from "playwright-core";
const exe = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage();
page.on("request", (r) => console.log("[req]", r.method(), r.url().slice(0, 160)));
page.on("response", (r) => console.log("[res]", r.status(), r.url().slice(0, 120)));
await page.goto("http://127.0.0.1:3000/pay/0xa279197a1d7a4b7398aa0248e95b8fcc6cdfb43220ade05d01add9c5468ea097", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(8000);
await browser.close();
