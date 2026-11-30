import { chromium } from "playwright-core";
const exe = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage();
page.on("request", (r) => { if (r.url().includes("8545") || r.url().includes("eth_")) console.log("[req]", r.method(), r.url().slice(0, 140)); });
page.on("response", (r) => { if (r.url().includes("8545")) console.log("[res]", r.status(), r.url().slice(0, 100)); });
page.on("requestfailed", (r) => console.log("[reqfail]", r.url().slice(0, 140), r.failure()?.errorText));
await page.goto("http://127.0.0.1:3000/pay/0xa279197a1d7a4b7398aa0248e95b8fcc6cdfb43220ade05d01add9c5468ea097", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
const probe = await page.evaluate(async () => {
  try {
    const res = await fetch("http://127.0.0.1:8545", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }) });
    return "fetch ok " + res.status + " " + (await res.text()).slice(0, 120);
  } catch (e) { return "fetch FAILED: " + e.message; }
});
console.log("probe:", probe);
await page.waitForTimeout(4000);
const text = await page.evaluate(() => document.body.innerText.slice(0, 300).replace(/\n+/g, " | "));
console.log("page:", text);
await browser.close();
