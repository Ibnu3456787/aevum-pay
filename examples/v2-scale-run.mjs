#!/usr/bin/env node
/**
 * AevumPayV2 scale-up run (3 Dec 2026, second run): grow live netting volume
 * vs rival scale claims. 20 actors, 25 epochs; per epoch a 20-invoice ring
 * mesh, an 8-invoice mesh, and two asymmetric pairs = 32 payments / 4
 * settlements per epoch (800 payments / 100 settlements if all complete).
 * Real txs only; every settle is simulated first and verified from its
 * NetSettled event. Testnet only (chain 44005, faucet tUSD8). Keys are
 * throwaways in ~/workspace/qday-aevum/keys/ (never printed).
 *
 *   AEVUMPAY_V2=0x… node v2-scale-run.mjs
 *
 * Resumable: progress is appended to ../tools/v2-scale-results.json after
 * each settlement; completed epochs are skipped on rerun.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  createPublicClient, createWalletClient, http, parseAbi, parseEventLogs, formatUnits,
  encodeFunctionData, keccak256,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const V2 = process.env.AEVUMPAY_V2;
if (!V2) throw new Error("set AEVUMPAY_V2");
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

/** Retry transient RPC failures (timeouts); rethrow real errors. */
async function withRetry(fn, label = "rpc") {
  let last;
  for (let i = 0; i < 8; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504/i.test(m)) throw e;
      console.log(`retry ${label} (${i + 1}): ${m.slice(0, 80)}`);
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
    }
  }
  throw last;
}

const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
const baseActors = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v2-actors.json`, "utf8"));
const scalePath = `${HOME}/workspace/qday-aevum/keys/v2-actors-scale.json`;
let scaleKeys;
if (existsSync(scalePath)) scaleKeys = JSON.parse(readFileSync(scalePath, "utf8"));
else {
  scaleKeys = {};
  for (const L of "GHIJKLMNOPQRST") scaleKeys[L] = generatePrivateKey();
  writeFileSync(scalePath, JSON.stringify(scaleKeys, null, 2), { mode: 0o600 });
}
const actors = [deployer, buyer,
  ...Object.values(baseActors).map((k) => privateKeyToAccount(k)),
  ...Object.values(scaleKeys).map((k) => privateKeyToAccount(k))];
const byAddr = new Map(actors.map((a) => [a.address.toLowerCase(), a]));
const wallet = (account) => createWalletClient({ account, chain, transport: http(RPC) });

const abi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt) returns (bytes32)",
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function netSetHash(bytes32[] invoiceIds, address[] payers) view returns (bytes32)",
  "function settleNet(bytes32[] invoiceIds, address[] payers, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
  "event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)",
]);
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const U = (x) => BigInt(Math.round(x * 1e6));
const bal = (a) => withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a] }), "balanceOf");
const nowSec = () => BigInt(Math.floor(Date.now() / 1000));

const resultsPath = new URL("../tools/v2-scale-results.json", import.meta.url);
let results = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, "utf8")) : { settlements: [], epochsDone: [] };
const save = () => writeFileSync(resultsPath, JSON.stringify(results, null, 2));

async function send(account, call) {
  // Sign locally and broadcast the raw tx: re-broadcasting the same raw tx is
  // idempotent (same hash), so RPC timeouts can be retried safely.
  const FLOORS = { settleNet: 3000000n };
  const data = encodeFunctionData(call);
  const est = await withRetry(() => pub.estimateGas({ to: call.address, data, account: account.address }), "estimateGas");
  const floor = FLOORS[call.functionName] ?? 600000n;
  const gas = est * 3n > floor ? est * 3n : floor;
  const nonce = await withRetry(() => pub.getTransactionCount({ address: account.address, blockTag: "pending" }), "nonce");
  const raw = await account.signTransaction({
    to: call.address, data, gas, nonce, gasPrice: 1000000000n, chainId: 44005, type: "legacy",
  });
  const hash = keccak256(raw);
  for (let i = 0; i < 10; i++) {
    try { await pub.sendRawTransaction({ serializedTransaction: raw }); break; }
    catch (e) {
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/already known|already imported|nonce too low/i.test(m)) break;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504/i.test(m)) throw e;
      console.log(`rebroadcast ${hash.slice(0, 10)} (${i + 1})`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  const rc = await withRetry(() => pub.waitForTransactionReceipt({ hash, timeout: 240000 }), "receipt");
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber, logs: rc.logs };
}
async function createInvoice(account, amount, memo) {
  const { hash, logs } = await send(account, { address: V2, abi, functionName: "createInvoice", args: [amount, memo, 0n] });
  const [log] = parseEventLogs({ abi, logs, eventName: "InvoiceCreated" });
  return { id: log.args.invoiceId, hash };
}
async function signConsent(account, setHash, maxDebit, expiry) {
  const signature = await account.signTypedData({
    domain: { name: "AevumPayV2", version: "1", chainId: 44005, verifyingContract: V2 },
    types: { NetConsent: [
      { name: "setHash", type: "bytes32" }, { name: "maxDebit", type: "uint256" }, { name: "expiry", type: "uint256" },
    ] },
    primaryType: "NetConsent",
    message: { setHash, maxDebit, expiry },
  });
  return { consent: { setHash, maxDebit, expiry }, signature };
}

/** Create a set of invoices (parallel across creators), preview, consent, simulate, settle, verify. */
async function runSet(label, specs) {
  if (results.settlements.some((x) => x.label === label)) { console.log(`${label} already recorded, skip`); return; }
  // specs: [{creator, payer, amount}] accounts
  const byCreator = new Map();
  specs.forEach((s, i) => {
    if (!byCreator.has(s.creator.address)) byCreator.set(s.creator.address, []);
    byCreator.get(s.creator.address).push({ ...s, idx: i });
  });
  const created = new Array(specs.length);
  await Promise.all([...byCreator.values()].map(async (list) => {
    for (const s of list) created[s.idx] = await createInvoice(s.creator, s.amount, `${label} #${s.idx + 1}`);
  }));
  const ids = created.map((c) => c.id);
  const payers = specs.map((s) => s.payer.address);
  // Independent net computation
  const nets = new Map();
  specs.forEach((s) => {
    nets.set(s.creator.address.toLowerCase(), (nets.get(s.creator.address.toLowerCase()) ?? 0n) + s.amount);
    nets.set(s.payer.address.toLowerCase(), (nets.get(s.payer.address.toLowerCase()) ?? 0n) - s.amount);
  });
  const gross = specs.reduce((a, s) => a + s.amount, 0n);
  const netMoved = [...nets.values()].filter((n) => n > 0n).reduce((a, n) => a + n, 0n);
  // Cross-check against previewNet
  const [parties, pNets, pGross, pMoved] = await withRetry(() => pub.readContract({ address: V2, abi, functionName: "previewNet", args: [ids, payers] }), "previewNet");
  if (pGross !== gross || pMoved !== netMoved) throw new Error(`${label}: preview mismatch gross ${pGross} vs ${gross}, moved ${pMoved} vs ${netMoved}`);
  parties.forEach((p, i) => {
    const mine = nets.get(p.toLowerCase()) ?? 0n;
    if (pNets[i] !== mine) throw new Error(`${label}: preview net mismatch for ${p}: ${pNets[i]} vs ${mine}`);
  });
  // Consents from net debtors (submitter's own debit needs no consent only if submitter is the debtor; sign for all debtors to be safe)
  const setHash = await withRetry(() => pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [ids, payers] }), "netSetHash");
  const consents = [], sigs = [];
  for (const [addr, net] of nets) {
    if (net < 0n) {
      const c = await signConsent(byAddr.get(addr), setHash, -net, nowSec() + 3600n);
      consents.push(c.consent); sigs.push(c.signature);
    }
  }
  const call = { address: V2, abi, functionName: "settleNet", args: [ids, payers, consents, sigs] };
  await withRetry(() => pub.simulateContract({ ...call, account: deployer.address }), "simulate"); // fail closed
  const r = await send(deployer, call);
  const [ev] = parseEventLogs({ abi, logs: r.logs, eventName: "NetSettled" });
  if (!ev || ev.args.gross !== gross || ev.args.netMoved !== netMoved || ev.args.invoiceCount !== BigInt(specs.length)) {
    throw new Error(`${label}: NetSettled event mismatch ${JSON.stringify(ev?.args)}`);
  }
  const rec = {
    label, tx: r.hash, block: r.block.toString(), gas: r.gasUsed.toString(),
    payments: specs.length, gross: gross.toString(), netMoved: netMoved.toString(),
    createTxs: created.map((c) => c.hash),
  };
  results.settlements.push(rec); save();
  console.log(`${label}: ${specs.length} payments, gross ${formatUnits(gross, 6)}, moved ${formatUnits(netMoved, 6)}, tx ${r.hash}`);
  return rec;
}

// ---- setup: fund + approve ----
console.log("actors:", actors.length);
if ((await withRetry(() => pub.getBalance({ address: deployer.address }), "getBalance")) < 8000000000000000n) {
  let funder = actors[1], best = 0n;
  for (const cand of actors.slice(0, 6)) {
    if (cand.address === deployer.address) continue;
    const cb = await withRetry(() => pub.getBalance({ address: cand.address }), "getBalance");
    if (cb > best) { best = cb; funder = cand; }
  }
  const nonce = await withRetry(() => pub.getTransactionCount({ address: funder.address, blockTag: "pending" }), "nonce");
  const raw = await funder.signTransaction({ to: deployer.address, value: 8000000000000000n, gas: 60000n, nonce, gasPrice: 1000000000n, chainId: 44005, type: "legacy" });
  const h = keccak256(raw);
  await withRetry(() => pub.sendRawTransaction({ serializedTransaction: raw }).catch((e) => { if (!/already known|nonce too low/i.test(`${e.message}`)) throw e; }), "topupDeployer");
  await withRetry(() => pub.waitForTransactionReceipt({ hash: h, timeout: 240000 }), "receipt");
  console.log("topped up deployer gas");
}
for (const a of actors) {
  const g = await withRetry(() => pub.getBalance({ address: a.address }), "getBalance");
  if (g < 2000000000000000n) {
    // fund gas from the richest of the first six actors (testnet pool)
    let funder = actors[0], best = 0n;
    for (const cand of actors.slice(0, 6)) {
      const cb = await withRetry(() => pub.getBalance({ address: cand.address }), "getBalance");
      if (cb > best) { best = cb; funder = cand; }
    }
    if (funder.address !== a.address) {
      const nonce = await withRetry(() => pub.getTransactionCount({ address: funder.address, blockTag: "pending" }), "nonce");
      const raw = await funder.signTransaction({ to: a.address, value: 4000000000000000n, gas: 60000n, nonce, gasPrice: 1000000000n, chainId: 44005, type: "legacy" });
      const h = keccak256(raw);
      await withRetry(() => pub.sendRawTransaction({ serializedTransaction: raw }).catch((e) => { if (!/already known|nonce too low/i.test(`${e.message}`)) throw e; }), "fundGas");
      await withRetry(() => pub.waitForTransactionReceipt({ hash: h, timeout: 240000 }), "receipt");
    }
  }
  const t = await bal(a.address);
  if (t < U(0.03)) await send(buyer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [a.address, U(0.03) - t] });
  const al = await withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "allowance", args: [a.address, V2] }), "allowance");
  if (al < U(0.5)) await send(a, { address: TUSD8, abi: erc20, functionName: "approve", args: [V2, U(2)] });
}
console.log("setup done; deployer tUSD8", formatUnits(await bal(deployer.address), 6), "buyer", formatUnits(await bal(buyer.address), 6));

const N = actors.length;
for (let epoch = 1; epoch <= 25; epoch++) {
  if (results.epochsDone.includes(epoch)) { console.log(`epoch ${epoch} already done, skip`); continue; }
  // rebalance guard
  for (const a of actors) {
    if ((await bal(a.address)) < U(0.01)) await send(buyer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [a.address, U(0.02)] });
  }
  // 1) ring-20 mesh
  const ring = actors.map((creator, i) => ({
    creator, payer: actors[(i + 1) % N], amount: 2000n + BigInt(((i * 7 + epoch) % 5) * 200),
  }));
  await runSet(`scale-e${epoch}-ring`, ring);
  // 2) mesh-8
  const mesh = [];
  for (let i = 0; i < 8; i++) {
    const ci = (epoch * 3 + i) % N;
    mesh.push({ creator: actors[ci], payer: actors[(ci + 3) % N], amount: 1000n + BigInt(((i * 11 + epoch * 5) % 4) * 1000) });
  }
  await runSet(`scale-e${epoch}-mesh`, mesh);
  // 3) two asymmetric pairs
  for (let p = 0; p < 2; p++) {
    const a = actors[(epoch * 2 + p * 5) % N], b = actors[(epoch * 2 + p * 5 + 1) % N];
    await runSet(`scale-e${epoch}-pair${p + 1}`, [
      { creator: b, payer: a, amount: 3000n },
      { creator: a, payer: b, amount: 1000n },
    ]);
  }
  results.epochsDone.push(epoch); save();
  const tot = results.settlements.reduce((x, s) => ({ p: x.p + s.payments, g: x.g + BigInt(s.gross), m: x.m + BigInt(s.netMoved) }), { p: 0, g: 0n, m: 0n });
  console.log(`epoch ${epoch} done. scale-run totals: ${results.settlements.length} settlements, ${tot.p} payments, gross ${formatUnits(tot.g, 6)}, moved ${formatUnits(tot.m, 6)}`);
}
console.log("SCALE RUN COMPLETE");
