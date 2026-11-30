// Debug: V1 standard pay click with full instrumentation.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = "https://rpc-test.qday.info";
const APP = "http://127.0.0.1:3001";
const EXE = `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
const HOME = process.env.HOME;
const V1 = "0xa353484f24acdd83d472debd870cbd117d6a4c45f3a879c81bce7095c14ab408";

const chain = { id: 44005, name: "Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const transport = http(RPC, { timeout: 60_000 });
const pc = createPublicClient({ chain, transport });
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);

const server = createServer(async (req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const body = await new Promise((resolve) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => resolve(d)); });
  let json = {};
  try { json = JSON.parse(body || "{}"); } catch { /* ignore */ }
  const send = (obj, code = 200) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };
  console.log(`[server] ${req.url}`, JSON.stringify(json).slice(0, 120));
  try {
    if (req.url === "/rpc") {
      const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: json.method, params: json.params ?? [] }) });
      const out = await r.json();
      if (out.error) { console.log(`[server] /rpc ${json.method} ERROR:`, String(out.error.message).slice(0, 120)); return send({ error: out.error.message || "rpc error" }, 500); }
      return send({ result: out.result });
    }
    if (req.url === "/send") {
      const wc = createWalletClient({ account: buyer, chain, transport });
      const tx = { to: json.to, data: json.data, value: BigInt(json.value ?? "0") };
      const est = await pc.estimateGas({ account: buyer, ...tx }).catch(() => 0n);
      const gas = est * 2n + 50_000n > 300_000n ? est * 2n + 50_000n : 300_000n;
      console.log(`[server] /send est=${est} gas=${gas}`);
      const hash = await wc.sendTransaction({ ...tx, gas, gasPrice: 1_000_000_000n, type: "legacy" });
      console.log(`[server] /send hash=${hash}`);
      return send({ hash });
    }
    return send({ error: "unknown" }, 404);
  } catch (e) { console.log(`[server] ERROR:`, String(e?.shortMessage ?? e?.message ?? e).slice(0, 200)); return send({ error: String(e?.shortMessage ?? e?.message ?? e) }, 500); }
});
await new Promise((r) => server.listen(3099, "127.0.0.1", r));

const browser = await chromium.launch({ executablePath: EXE, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
await page.route("**/*", async (route) => {
  const req = route.request();
  if (req.url().includes("rpc-test.qday.info")) {
    const postData = req.postData() ?? "";
    let method = "?";
    try { const j = JSON.parse(postData); method = Array.isArray(j) ? j.map((x) => x.method).join(",") : j.method; } catch { /* ignore */ }
    try {
      const r = await fetch("https://rpc-test.qday.info", { method: req.method(), headers: { "Content-Type": "application/json" }, body: postData || undefined });
      const text = await r.text();
      console.log(`[page-rpc] ${method} -> ${r.status}`);
      await route.fulfill({ status: r.status, contentType: "application/json", body: text });
    } catch (e) { console.log(`[page-rpc] ${method} -> FAIL ${String(e).slice(0, 80)}`); await route.abort(); }
  } else await route.continue();
});
await page.addInitScript((address) => {
  window.ethereum = {
    isMetaMask: true, chainId: "0xabe5", selectedAddress: address, on: () => {}, removeListener: () => {},
    request: async ({ method, params }) => {
      params = params || [];
      switch (method) {
        case "eth_requestAccounts": case "eth_accounts": return [address];
        case "eth_chainId": return "0xabe5";
        case "net_version": return "44005";
        case "eth_sendTransaction": {
          const tx = params[0];
          const r = await fetch("http://127.0.0.1:3099/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: tx.to, data: tx.data || "0x", value: tx.value || "0x0" }) });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error || "send failed");
          return j.hash;
        }
        case "wallet_switchEthereumChain": case "wallet_addEthereumChain": return null;
        case "eth_subscribe": return "0x1";
        case "eth_unsubscribe": return true;
        default: {
          const r = await fetch("http://127.0.0.1:3099/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, params }) });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error || "rpc failed");
          return j.result;
        }
      }
    },
  };
}, buyer.address);
page.on("pageerror", (e) => console.log("[pageerror]", String(e.message).slice(0, 250)));
page.on("console", (m) => { if (m.type() === "error") console.log("[console.error]", m.text().slice(0, 200)); });
page.on("requestfailed", (r) => console.log("[requestfailed]", r.url().slice(0, 80), (r.failure()?.errorText ?? "").slice(0, 60)));

await page.goto(`${APP}/pay/${V1}`, { waitUntil: "networkidle", timeout: 60_000 });
await page.waitForTimeout(3000);
await page.locator("button[role='radio']:has-text('Standard')").click();
console.log("clicked Standard, now clicking pay…");
await page.locator("button:has-text('Approve & pay')").click();
console.log("clicked pay at t=0");
for (let i = 1; i <= 12; i++) {
  await page.waitForTimeout(10000);
  const btnText = await page.locator("button.btn.big.block").last().innerText().catch(() => "?");
  const good = await page.locator(".notice.good").count();
  const bad = await page.locator(".notice.bad").count();
  const badText = bad ? (await page.locator(".notice.bad").first().innerText()).replace(/\n/g, " | ").slice(0, 200) : "";
  const steps = await page.locator(".step-state").allTextContents().catch(() => []);
  console.log(`t+${i * 10}s btn=[${btnText.replace(/\n/g, " ").slice(0, 60)}] good=${good} bad=${bad} ${badText} steps=${JSON.stringify(steps)}`);
  if (good) break;
}
await page.screenshot({ path: "./demo-shots/debug-pay-result.png" });
await browser.close();
server.close();
console.log("DEBUG DONE");
