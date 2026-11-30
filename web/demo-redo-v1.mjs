// Redo: pay V1 (standard) properly in the UI + retake shots 05/14/15/16.
// V1's first attempt was cut short by a false-positive wait (the word "Paid"
// in the static step text). This run waits for the real success notice.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = "https://rpc-test.qday.info";
const APP = "http://127.0.0.1:3001";
const SHOTS = new URL("./demo-shots/", import.meta.url).pathname;
const EXE = `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
const HOME = process.env.HOME;
const V1 = "0xa353484f24acdd83d472debd870cbd117d6a4c45f3a879c81bce7095c14ab408";

const chain = { id: 44005, name: "Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const transport = http(RPC, { timeout: 60_000 });
const pc = createPublicClient({ chain, transport });
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);

const accounts = { buyer, deployer };
let activeRole = "buyer";
const active = () => accounts[activeRole];

const server = createServer(async (req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const body = await new Promise((resolve) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => resolve(d)); });
  let json = {};
  try { json = JSON.parse(body || "{}"); } catch { /* ignore */ }
  const send = (obj, code = 200) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };
  try {
    if (req.url === "/rpc") {
      const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: json.method, params: json.params ?? [] }) });
      const out = await r.json();
      if (out.error) return send({ error: out.error.message || "rpc error" }, 500);
      return send({ result: out.result });
    }
    if (req.url === "/send") {
      const wc = createWalletClient({ account: active(), chain, transport });
      const tx = { to: json.to, data: json.data, value: BigInt(json.value ?? "0") };
      const est = await pc.estimateGas({ account: active(), ...tx }).catch(() => 0n);
      const gas = est * 2n + 50_000n > 300_000n ? est * 2n + 50_000n : 300_000n;
      const hash = await wc.sendTransaction({ ...tx, gas, gasPrice: 1_000_000_000n, type: "legacy" });
      return send({ hash });
    }
    if (req.url === "/signTypedData") {
      const sig = await active().signTypedData({ domain: json.domain, types: json.types, primaryType: json.primaryType, message: json.message });
      return send({ signature: sig });
    }
    if (req.url === "/signMessage") {
      const sig = await active().signMessage({ message: json.message });
      return send({ signature: sig });
    }
    return send({ error: "unknown route" }, 404);
  } catch (e) { return send({ error: String(e?.shortMessage ?? e?.message ?? e) }, 500); }
});
await new Promise((r) => server.listen(3099, "127.0.0.1", r));

function initScript(address) {
  return `
  (() => {
    const SERVER = "http://127.0.0.1:3099";
    const ADDR = "${address}";
    const listeners = {};
    async function post(path, body) {
      const r = await fetch(SERVER + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
      return j;
    }
    const eth = {
      isMetaMask: true, isConnected: () => true, chainId: "0xabe5", selectedAddress: ADDR,
      on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
      removeAllListeners: () => { for (const k in listeners) listeners[k] = []; },
      request: async ({ method, params }) => {
        params = params || [];
        switch (method) {
          case "eth_requestAccounts": case "eth_accounts": return [ADDR];
          case "eth_chainId": return "0xabe5";
          case "net_version": return "44005";
          case "eth_sendTransaction": {
            const tx = params[0];
            const out = await post("/send", { to: tx.to, data: tx.data || "0x", value: tx.value || "0x0" });
            return out.hash;
          }
          case "eth_signTypedData_v4": {
            const data = typeof params[1] === "string" ? JSON.parse(params[1]) : params[1];
            const out = await post("/signTypedData", { domain: data.domain, types: data.types, primaryType: data.primaryType, message: data.message });
            return out.signature;
          }
          case "personal_sign": case "eth_sign": {
            const msg = params[1] !== undefined ? params[1] : params[0];
            const out = await post("/signMessage", { message: msg });
            return out.signature;
          }
          case "wallet_switchEthereumChain": case "wallet_addEthereumChain": return null;
          case "eth_subscribe": return "0x1";
          case "eth_unsubscribe": return true;
          default: {
            const out = await post("/rpc", { method, params });
            return out.result;
          }
        }
      },
    };
    window.ethereum = eth;
  })();`;
}

const browser = await chromium.launch({ executablePath: EXE, args: ["--no-sandbox"] });
async function newPageFor(role) {
  activeRole = role;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.url().includes("rpc-test.qday.info")) {
      const postData = req.postData() ?? "";
      try {
        const r = await fetch("https://rpc-test.qday.info", { method: req.method(), headers: { "Content-Type": "application/json" }, body: postData || undefined });
        await route.fulfill({ status: r.status, contentType: "application/json", body: await r.text() });
      } catch { await route.abort(); }
    } else await route.continue();
  });
  await page.addInitScript(initScript(accounts[role].address));
  page.on("pageerror", (e) => console.log("  [pageerror]", String(e.message).slice(0, 160)));
  return { ctx, page };
}
async function shot(page, name, note = "") {
  await page.screenshot({ path: `${SHOTS}${name}.png` });
  console.log(`  shot ${name}.png — ${note}`);
}
// Wait for the REAL success notice (green box with "Paid X tUSD8"), not the
// static step text that also contains the word "Paid".
async function waitPaidReal(page, timeout = 180_000) {
  await page.locator(".notice.good:has-text('Paid')").first().waitFor({ timeout });
}

try {
  // V1 standard pay as buyer (allowance 0.5 already set, so UI skips approve).
  {
    const { ctx, page } = await newPageFor("buyer");
    await page.goto(`${APP}/pay/${V1}`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await page.locator("button[role='radio']:has-text('Standard')").click();
    await shot(page, "04-pay-standard", "Pay page — Standard mode (approve + pay)");
    await page.locator("button:has-text('Approve & pay')").click();
    await waitPaidReal(page);
    await page.waitForTimeout(1500);
    await shot(page, "05-paid-standard", "Standard pay — Paid, confirmed on-chain");
    const notice = await page.locator(".notice.good").first().innerText().catch(() => "");
    console.log("  success notice:", notice.replace(/\n/g, " | ").slice(0, 200));
    await ctx.close();
  }
  // Retake dashboard / activity / receipt as deployer (now including V1 paid).
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/dashboard", { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "14-dashboard", "Dashboard — totals from contract events");
    await page.goto(APP + "/activity", { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "15-activity", "Activity feed — live contract events");
    await page.goto(`${APP}/receipts/${V1}`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "16-receipt", "Receipt — on-chain proof for invoice V1");
    await ctx.close();
  }
  console.log("REDO DONE");
} catch (e) {
  console.error("REDO FAILED:", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
