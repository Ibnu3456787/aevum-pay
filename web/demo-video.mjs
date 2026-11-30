// Demo-video driver for Aevum Pay — drives the REAL prod UI (port 3001) on the
// REAL Aevum testnet (44005) with an injected EIP-1193 wallet backed by throwaway
// testnet keys. No real funds. Produces screenshots in web/demo-shots/ + a
// manifest for the ffmpeg assembly step.
//
// How it works: a tiny local signing server (127.0.0.1:3099) holds the demo
// keys. The page gets a minimal window.ethereum that forwards reads to the
// testnet RPC and sends/signs through the server. RainbowKit's "Injected"
// connector picks it up like MetaMask. Gas is always estimated then padded
// (the Aevum RPC underestimates ~2.5x — see ONCHAIN-EVIDENCE.md).
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { chromium } from "playwright-core";
import {
  createPublicClient, createWalletClient, http, parseUnits, formatUnits,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const RPC = "https://rpc-test.qday.info";
const APP = "http://127.0.0.1:3001";
const PAY = "0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483";
const SHOTS = new URL("./demo-shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const HOME = process.env.HOME;

const chain = { id: 44005, name: "Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const transport = http(RPC, { timeout: 60_000 });
const pc = createPublicClient({ chain, transport });

const deployerJson = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8"));
const deployer = privateKeyToAccount(deployerJson.data[0].private_key);
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
// Fresh video-agent wallet (throwaway, testnet only).
const agentKeyPath = `${HOME}/workspace/qday-aevum/keys/testnet-video-agent.json`;
let videoAgent;
if (existsSync(agentKeyPath)) {
  videoAgent = privateKeyToAccount(JSON.parse(readFileSync(agentKeyPath, "utf8")).private_key);
} else {
  const k = generatePrivateKey();
  videoAgent = privateKeyToAccount(k);
  writeFileSync(agentKeyPath, JSON.stringify({ address: videoAgent.address, private_key: k }, null, 2));
  const { chmodSync } = await import("node:fs");
  chmodSync(agentKeyPath, 0o600);
}

const roles = { deployer, buyer, agent: videoAgent };
let activeRole = "deployer";
const active = () => roles[activeRole];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- signing server ----------------
const server = createServer(async (req, res) => {
  // CORS: the app page (origin 127.0.0.1:3001) fetches this server cross-origin
  // (different port) with Content-Type: application/json, so the browser sends
  // an OPTIONS preflight first. Without these headers every call fails with
  // net::ERR_FAILED even though the server answers.
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const body = await new Promise((resolve) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => resolve(d)); });
  let json = {};
  try { json = JSON.parse(body || "{}"); } catch { /* ignore */ }
  const send = (obj, code = 200) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };
  try {
    if (req.url === "/account") return send({ address: active().address, role: activeRole });
    if (req.url === "/setAccount") { activeRole = json.role; return send({ address: active().address, role: activeRole }); }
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
  } catch (e) {
    return send({ error: String(e?.shortMessage ?? e?.message ?? e) }, 500);
  }
});
await new Promise((r) => server.listen(3099, "127.0.0.1", r));
console.log("signing server on 127.0.0.1:3099");

// ---------------- setup funding (simulated first) ----------------
async function setupFunding() {
  const deployerClient = createWalletClient({ account: deployer, chain, transport });
  const buyerTok = await pc.readContract({ address: TOKEN, abi: [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] }], functionName: "balanceOf", args: [buyer.address] });
  console.log(`buyer tUSD8=${formatUnits(buyerTok, 6)} (needs 1.0 for V1+V2)`);
  if (buyerTok < parseUnits("1", 6)) {
    const args = { address: TOKEN, abi: [{ name: "transfer", type: "function", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] }], functionName: "transfer", args: [buyer.address, parseUnits("1", 6)] };
    await pc.simulateContract({ account: deployer, ...args });
    const h = await deployerClient.writeContract({ ...args, gas: 300_000n, gasPrice: 1_000_000_000n, type: "legacy" });
    await pc.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
    console.log(`topped buyer +1 tUSD8: ${h}`);
  }
  const agentBal = await pc.getBalance({ address: videoAgent.address });
  console.log(`video-agent tQDAY=${formatUnits(agentBal, 18)} address=${videoAgent.address}`);
  if (agentBal < parseUnits("0.01", 18)) {
    await pc.call({ account: deployer, to: videoAgent.address, value: parseUnits("0.02", 18) });
    const h = await deployerClient.sendTransaction({ to: videoAgent.address, value: parseUnits("0.02", 18), gas: 100_000n, gasPrice: 1_000_000_000n, type: "legacy" });
    await pc.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
    console.log(`funded video-agent 0.02 tQDAY: ${h}`);
  }
}
await setupFunding();

// ---------------- provider init script ----------------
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
      isMetaMask: true,
      isConnected: () => true,
      chainId: "0xabe5", // 44005 — NOT 0xac15 (that is 44053!)
      selectedAddress: ADDR,
      on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
      removeAllListeners: () => { for (const k in listeners) listeners[k] = []; },
      request: async ({ method, params }) => {
        params = params || [];
        switch (method) {
          case "eth_requestAccounts":
          case "eth_accounts": return [ADDR];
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
          case "personal_sign":
          case "eth_sign": {
            const msg = params[1] !== undefined ? params[1] : params[0];
            const out = await post("/signMessage", { message: msg });
            return out.signature;
          }
          case "wallet_switchEthereumChain":
          case "wallet_addEthereumChain": return null;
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
    window.addEventListener("eip6963:requestProvider", (e) => {
      window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: { uuid: "demo-injected", name: "Injected", icon: "", rdns: "demo.injected" }, provider: eth }) }));
    });
  })();`;
}

// ---------------- playwright helpers ----------------
const manifest = [];
async function shot(page, name, note = "") {
  const file = `${SHOTS}${name}.png`;
  await page.screenshot({ path: file });
  manifest.push({ file: `demo-shots/${name}.png`, note });
  console.log(`  shot ${name}.png — ${note}`);
}
async function newPageFor(role) {
  activeRole = role;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  // The headless browser cannot use the VM's authenticated egress proxy, so
  // the app's own direct RPC calls would fail. Intercept them and fulfill
  // from node, which reaches the RPC fine through the proxy env.
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.url().includes("rpc-test.qday.info")) {
      const postData = req.postData() ?? "";
      try {
        const r = await fetch("https://rpc-test.qday.info", { method: req.method(), headers: { "Content-Type": "application/json" }, body: postData || undefined });
        await route.fulfill({ status: r.status, contentType: "application/json", body: await r.text() });
      } catch { await route.abort(); }
    } else {
      await route.continue();
    }
  });
  await page.addInitScript(initScript(roles[role].address));
  page.on("pageerror", (e) => console.log("  [pageerror]", String(e.message).slice(0, 160)));
  return { ctx, page };
}
async function connectWallet(page) {
  // wagmi often auto-connects the injected wallet on load — check first.
  const already = page.locator("header button:has-text('0x')").first();
  if (await already.count()) { console.log("  already connected (auto)"); return; }
  const btn = page.locator("header button:has-text('Connect Wallet')").first();
  await btn.waitFor({ timeout: 30_000 });
  await btn.click();
  await page.waitForTimeout(1200);
  // RainbowKit modal: pick the Injected wallet.
  const opt = page.locator("button:has-text('Injected')").first();
  try {
    await opt.waitFor({ timeout: 8000 });
    await opt.click();
  } catch {
    await page.screenshot({ path: `${SHOTS}debug-connect-modal.png` });
    console.log("  !! connect modal options unclear — see debug-connect-modal.png");
    throw new Error("could not find Injected wallet option");
  }
  await page.waitForTimeout(2500);
  console.log(`  connected as ${roles[activeRole].address.slice(0, 10)}… (${activeRole})`);
}
// Wait for the REAL success notice (green box "Paid X tUSD8"), NOT the static
// step text "The Paid event is your receipt" — that false-positives.
async function waitPaid(page, timeout = 180_000) {
  await page.locator(".notice.good:has-text('Paid')").first().waitFor({ timeout });
}

const browser = await chromium.launch({
  executablePath: EXE,
  args: ["--no-sandbox"],
});
const invoices = {};
try {
  // ---- Scene 1: landing (deployer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/", { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "01-landing", "Landing — Aevum Pay hero");
    await connectWallet(page);
    await page.waitForTimeout(1500);
    await shot(page, "01b-landing-connected", "Landing — wallet connected (deployer)");
    await ctx.close();
  }
  // ---- Scene 2: create invoice V1 (deployer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/invoices/new", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.fill("#amount", "0.5");
    await page.fill("#memo", "Demo video — Web design");
    await shot(page, "02-create-form", "Create invoice form — 0.5 tUSD8, memo filled");
    await page.locator("button:has-text('Create invoice')").click();
    await page.locator("text=Payment link").first().waitFor({ timeout: 120_000 });
    await page.waitForTimeout(1500);
    const link = await page.locator("#pay-link").inputValue();
    invoices.v1 = link.split("/pay/")[1];
    console.log(`  V1 invoice: ${invoices.v1}`);
    await shot(page, "03-invoice-qr", "Invoice created — payment link + QR code");
    await ctx.close();
  }
  // ---- Scene 3: standard pay V1 (buyer) ----
  {
    const { ctx, page } = await newPageFor("buyer");
    await page.goto(`${APP}/pay/${invoices.v1}`, { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.waitForTimeout(1500);
    await page.locator("button[role='radio']:has-text('Standard')").click();
    await shot(page, "04-pay-standard", "Pay page — Standard mode (approve + pay)");
    await page.locator("button:has-text('Approve & pay')").click();
    await page.waitForTimeout(3000);
    await shot(page, "04b-pay-standard-progress", "Standard pay — approve step in progress");
    await waitPaid(page);
    await page.waitForTimeout(1500);
    await shot(page, "05-paid-standard", "Standard pay — Paid, confirmed on-chain");
    await ctx.close();
  }
  // ---- Scene 4: create invoice V2 (deployer) + gasless pay (buyer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/invoices/new", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.fill("#amount", "0.5");
    await page.fill("#memo", "Demo video — Gasless");
    await page.locator("button:has-text('Create invoice')").click();
    await page.locator("text=Payment link").first().waitFor({ timeout: 120_000 });
    const link = await page.locator("#pay-link").inputValue();
    invoices.v2 = link.split("/pay/")[1];
    console.log(`  V2 invoice: ${invoices.v2}`);
    await ctx.close();
  }
  {
    const { ctx, page } = await newPageFor("buyer");
    await page.goto(`${APP}/pay/${invoices.v2}`, { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.waitForTimeout(1500);
    // Default mode is gasless when the relayer is live.
    await shot(page, "06-pay-gasless", "Pay page — Gasless mode (sign once, relayer submits)");
    await page.locator("button:has-text('Sign & pay')").click();
    await waitPaid(page);
    await page.waitForTimeout(1500);
    await shot(page, "07-paid-gasless", "Gasless pay — Paid, buyer spent no gas");
    await ctx.close();
  }
  // ---- Scene 5: register video agent (deployer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/agents", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.fill("#agent-name", "demo-bot");
    await page.fill("#agent-address", videoAgent.address);
    await page.fill("#agent-limit", "2");
    const dt = new Date(Date.now() + 7 * 86400_000);
    const local = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await page.fill("#agent-expiry", local);
    await shot(page, "08-agents-register", "Register agent — demo-bot, limit 2 tUSD8, 7 days");
    await page.locator("button:has-text('Register agent')").click();
    await page.locator("text=Agent registered").first().waitFor({ timeout: 120_000 });
    await page.waitForTimeout(2000);
    await shot(page, "09-agents-list", "Agents list — demo-bot registered, approve next");
    // Approve AevumPay for the limit (owner approval the agent spends from).
    const approveBtn = page.locator("button:has-text('Approve')").first();
    if (await approveBtn.count()) {
      await approveBtn.click();
      await page.waitForTimeout(15000);
      console.log("  owner approval sent");
    }
    await shot(page, "09b-agents-approved", "Agents list — owner approval done");
    await ctx.close();
  }
  // ---- Scene 6: agent pays V3 (video-agent) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/invoices/new", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.fill("#amount", "0.5");
    await page.fill("#memo", "Demo video — Agent pay");
    await page.locator("button:has-text('Create invoice')").click();
    await page.locator("text=Payment link").first().waitFor({ timeout: 120_000 });
    const link = await page.locator("#pay-link").inputValue();
    invoices.v3 = link.split("/pay/")[1];
    console.log(`  V3 invoice: ${invoices.v3}`);
    await ctx.close();
  }
  {
    const { ctx, page } = await newPageFor("agent");
    await page.goto(`${APP}/pay/${invoices.v3}`, { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.waitForTimeout(1500);
    await page.locator("button[role='radio']:has-text('As agent')").click();
    await page.fill("#agent-address", videoAgent.address);
    await page.waitForTimeout(2500);
    await shot(page, "10-agent-pay", "Pay page — As agent mode, demo-bot 0.5 / 2 tUSD8");
    const cta = page.locator("button.btn.big.block").last();
    await cta.click();
    await waitPaid(page);
    await page.waitForTimeout(1500);
    await shot(page, "11-agent-paid", "Agent pay — Paid by demo-bot, within its limit");
    await ctx.close();
  }
  // ---- Scene 7: revoke the agent (deployer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/agents", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.waitForTimeout(2000);
    await shot(page, "12-agents-before-revoke", "Agents list — demo-bot spent 0.5 / 2 tUSD8");
    const revokeBtn = page.locator("button:has-text('Revoke agent')").last();
    await revokeBtn.click();
    await page.waitForTimeout(12000);
    await shot(page, "13-agents-revoked", "Agents list — demo-bot Revoked, stops immediately");
    await ctx.close();
  }
  // ---- Scene 8: dashboard + activity + receipt (deployer) ----
  {
    const { ctx, page } = await newPageFor("deployer");
    await page.goto(APP + "/dashboard", { waitUntil: "networkidle", timeout: 60_000 });
    await connectWallet(page);
    await page.waitForTimeout(2500);
    await shot(page, "14-dashboard", "Dashboard — totals from contract events");
    await page.goto(APP + "/activity", { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "15-activity", "Activity feed — live contract events");
    await page.goto(`${APP}/receipts/${invoices.v1}`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2500);
    await shot(page, "16-receipt", "Receipt — on-chain proof for invoice V1");
    await ctx.close();
  }
} catch (e) {
  console.error("DRIVER FAILED:", e?.message ?? e);
  try { await browser.close(); } catch { /* ignore */ }
  server.close();
  writeFileSync(new URL("./demo-shots/manifest.json", import.meta.url).pathname, JSON.stringify({ invoices, shots: manifest, error: String(e?.message ?? e) }, null, 2));
  process.exit(1);
}
await browser.close();
server.close();
writeFileSync(new URL("./demo-shots/manifest.json", import.meta.url).pathname, JSON.stringify({ invoices, shots: manifest }, null, 2));
console.log("DONE. invoices:", JSON.stringify(invoices));
