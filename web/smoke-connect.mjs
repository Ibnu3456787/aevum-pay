// Smoke test: injected provider + proxy, connect flow only. No txs.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const EXE = `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
const deployer = JSON.parse(readFileSync(`${process.env.HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8"));
const addr = deployer.data[0].address;
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || "";
console.log("proxy set:", proxy ? proxy.replace(/:\/\/[^@]*@/, "://***@").slice(0, 60) : "(none)");
const browser = await chromium.launch({
  executablePath: EXE,
  args: ["--no-sandbox", ...(proxy ? [`--proxy-server=${proxy}`] : [])],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
await page.addInitScript((address) => {
  window.ethereum = {
    isMetaMask: true,
    chainId: "0xabe5",
    selectedAddress: address,
    on: () => {}, removeListener: () => {},
    request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [address];
      if (method === "eth_chainId") return "0xabe5";
      if (method === "net_version") return "44005";
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      const r = await fetch("https://rpc-test.qday.info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    },
  };
}, addr);
page.on("pageerror", (e) => console.log("[pageerror]", String(e.message).slice(0, 200)));
await page.goto("http://127.0.0.1:3001/", { waitUntil: "networkidle", timeout: 60_000 });
await page.waitForTimeout(3000);
console.log("header buttons:", JSON.stringify(await page.locator("header button").allTextContents()));
const btn = page.locator("header button:has-text('Connect Wallet')").first();
console.log("connect btn count:", await btn.count());
if (await btn.count()) {
  await btn.click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "./demo-shots/debug-connect-modal.png" });
  const opts = await page.locator("button:has-text('Injected')").count();
  console.log("Injected option count:", opts);
  if (opts) {
    await page.locator("button:has-text('Injected')").first().click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: "./demo-shots/debug-connected.png" });
    console.log("header after connect:", JSON.stringify(await page.locator("header").innerText()).slice(0, 200));
  }
}
await browser.close();
console.log("SMOKE DONE");
