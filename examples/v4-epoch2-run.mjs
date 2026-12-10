#!/usr/bin/env node
/**
 * AevumPayV4 epoch-2 run (10 Dec 2026): larger live testnet netting epoch
 * against the EXISTING V4 contract (no redeploy). Two disjoint actor groups
 * run concurrently:  GROUP=0|1 node v4-epoch2-run.mjs
 * 1,100 sets × 256 invoices = 281,600 payments per group (563,200 total).
 * Every settle is simulated (eth_call via estimateGas) before broadcast and
 * verified from its NetSettled event + isPaid spot-check + custody-zero
 * check. Receipts appended to ../tools/v4-epoch2-g<G>-results.json after
 * each set; reruns skip completed sets and reuse in-flight creates.
 * Testnet only (chain 44005). Gas price 20,000 wei (probed: 5,000 wei
 * included in 1.4s; baseFee 7 wei). Keys are throwaways, never printed.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  createPublicClient, http, parseAbi, parseEventLogs, encodeFunctionData, keccak256, encodeAbiParameters,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const V4 = "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GROUP = Number(process.env.GROUP ?? "0");
const GAS_PRICE = 20_000n;
const SETS = 5400; // extended 10 Dec ~09:00 WIB per pace note: run toward 11 Dec 06:00 hard stop, stop services ~03:30 WIB for verification buffer
const PER_SET = 128; // contract MAX_NET_SET = 128 (AevumPayV4.sol:190)
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 30000, retryCount: 1, retryDelay: 1000 }) });

/** Run async fn over items with bounded concurrency (RPC saturates above ~8). */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function withRetry(fn, label = "rpc") {
  let last;
  for (let i = 0; i < 10; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/reverted/i.test(m)) throw e;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504|429/i.test(m)) throw e;
      console.log(`retry ${label} (${i + 1}): ${m.slice(0, 80)}`);
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
    }
  }
  throw last;
}

const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
const baseActors = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v2-actors.json`, "utf8"));
const scaleKeys = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v2-actors-scale.json`, "utf8"));
const allActors = [deployer, buyer,
  ...Object.values(baseActors).map((k) => privateKeyToAccount(k)),
  ...Object.values(scaleKeys).map((k) => privateKeyToAccount(k))];
const actors = GROUP === 0 ? allActors.slice(0, 10) : allActors.slice(10, 20);
const byAddr = new Map(actors.map((a) => [a.address.toLowerCase(), a]));

const abi = parseAbi([
  "function createInvoicesBatch(uint256[] amounts, string[] memos, uint64 dueAt) returns (bytes32[])",
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function settleNet(bytes32[] invoiceIds, address[] payers, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "function isPaid(bytes32 invoiceId) view returns (bool)",
  "function token() view returns (address)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
  "event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)",
]);
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const resultsPath = new URL(`../tools/v4-epoch2-g${GROUP}-results.json`, import.meta.url);
let results = existsSync(resultsPath)
  ? JSON.parse(readFileSync(resultsPath, "utf8"))
  : { contract: V4, chainId: 44005, group: GROUP, perSet: PER_SET, sets: [], inFlight: {} };
const save = () => writeFileSync(resultsPath, JSON.stringify(results, null, 2));

async function send(account, call, gasFloor = 600_000n) {
  const data = encodeFunctionData(call);
  // Simulate before broadcast: estimateGas reverts here if the call would fail.
  const est = await withRetry(() => pub.estimateGas({ to: call.address, data, account: account.address }), "estimateGas");
  if (est > 22_000_000n) throw new Error(`gas estimate too high: ${est}`);
  const gas = est * 13n / 10n > gasFloor ? est * 13n / 10n : gasFloor;
  if (gas > 29_000_000n) throw new Error(`gas too high: ${gas}`);
  const nonce = await withRetry(() => pub.getTransactionCount({ address: account.address, blockTag: "pending" }), "nonce");
  const raw = await account.signTransaction({ to: call.address, data, gas, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  for (let i = 0; i < 10; i++) {
    try { await pub.sendRawTransaction({ serializedTransaction: raw }); break; }
    catch (e) {
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/already known|already imported|nonce too low/i.test(m)) break;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504|429/i.test(m)) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  const rc = await withRetry(() => pub.waitForTransactionReceipt({ hash, timeout: 240000, pollingInterval: 500 }), "receipt");
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber, logs: rc.logs };
}

async function signConsent(account, setHash, maxDebit, expiry) {
  return account.signTypedData({
    domain: { name: "AevumPayV4", version: "1", chainId: 44005, verifyingContract: V4 },
    types: { NetConsent: [{ name: "setHash", type: "bytes32" }, { name: "maxDebit", type: "uint256" }, { name: "expiry", type: "uint256" }] },
    primaryType: "NetConsent",
    message: { setHash, maxDebit, expiry },
  });
}

/** Deterministic set plan: ring mesh with periodic asymmetry, amounts 1800..2200 units. */
function planSet(s) {
  const plan = [];
  for (let i = 0; i < PER_SET; i++) {
    const creator = actors[i % actors.length];
    const payer = i % 16 === 15 ? actors[(i + 7) % actors.length] : actors[(i + 1) % actors.length];
    const amount = BigInt(2000 + ((i * 37 + s * 11 + GROUP * 131) % 401) - 200);
    plan.push({ creator, payer, amount });
  }
  return plan;
}

async function rebalance() {
  const bals = await Promise.all(actors.map((a) =>
    withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a.address] }), "balanceOf")));
  for (let i = 0; i < actors.length; i++) {
    while (bals[i] < 25_000n) {
      let richest = -1;
      bals.forEach((b, j) => { if (j !== i && (richest < 0 || b > bals[richest])) richest = j; });
      const spare = bals[richest] - 55_000n;
      if (spare <= 0n) throw new Error("rebalance: no donor with spare balance");
      const top = 70_000n - bals[i] < spare ? 70_000n - bals[i] : spare;
      await send(actors[richest], { address: TUSD8, abi: erc20, functionName: "transfer", args: [actors[i].address, top] });
      console.log(`rebalance: ${top} units -> ${actors[i].address.slice(0, 10)}`);
      bals[richest] -= top; bals[i] += top;
    }
  }
}

async function main() {
  const cid = await withRetry(() => pub.getChainId(), "chainId");
  if (cid !== 44005) throw new Error(`wrong chain ${cid}`);
  const tok = await withRetry(() => pub.readContract({ address: V4, abi, functionName: "token" }), "token");
  if (tok.toLowerCase() !== TUSD8.toLowerCase()) throw new Error(`V4 token mismatch ${tok}`);
  console.log(`EPOCH2 g${GROUP}: V4 ${V4} chain 44005, ${actors.length} actors, target ${SETS} sets × ${PER_SET} = ${SETS * PER_SET} payments`);

  for (const a of actors) {
    const al = await withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "allowance", args: [a.address, V4] }), "allowance");
    if (al < 10_000_000n) {
      await send(a, { address: TUSD8, abi: erc20, functionName: "approve", args: [V4, 2n ** 256n - 1n] });
      console.log(`approved ${a.address.slice(0, 10)}`);
    }
  }

  const runStart = Date.now();
  const done = new Set(results.sets.map((x) => x.set));
  for (let s = 0; s < SETS; s++) {
    if (done.has(s)) continue;
    const t0 = Date.now();
    const plan = planSet(s);

    let created = results.inFlight[s]?.created;
    if (created && created.length !== PER_SET) { delete results.inFlight[s]; created = undefined; }
    if (!created) {
      const byCreator = new Map();
      plan.forEach((p, idx) => {
        if (!byCreator.has(p.creator.address)) byCreator.set(p.creator.address, []);
        byCreator.get(p.creator.address).push({ ...p, idx });
      });
      created = new Array(PER_SET);
      const createTxs = [];
      await mapLimit([...byCreator.entries()], 10, async ([addr, items]) => {
        const acct = byAddr.get(addr.toLowerCase());
        const { hash, logs } = await send(acct, {
          address: V4, abi, functionName: "createInvoicesBatch",
          args: [items.map((x) => x.amount), items.map(() => `epoch2-g${GROUP}-${s}`), 0n],
        }, 3_000_000n);
        createTxs.push(hash);
        const evs = parseEventLogs({ abi, logs, eventName: "InvoiceCreated" });
        if (evs.length !== items.length) throw new Error(`set ${s}: expected ${items.length} InvoiceCreated, got ${evs.length}`);
        evs.forEach((ev, k) => { created[items[k].idx] = ev.args.invoiceId; });
      });
      results.inFlight[s] = { created, createTxs };
      save();
    }

    const ids = created;
    const payers = plan.map((p) => p.payer.address);
    const setHash = keccak256(encodeAbiParameters([{ type: "bytes32[]" }, { type: "address[]" }], [ids, payers]));
    // Recovery: a previous process may have settled this set on-chain but
    // died before recording it. If every invoice is Paid, recover the
    // NetSettled tx from chain logs and record the set instead of settling.
    const firstPaid = await withRetry(() => pub.readContract({ address: V4, abi, functionName: "isPaid", args: [ids[0]] }), "isPaid");
    if (firstPaid) {
      const paidFlags = await mapLimit(ids, 8, (id) => withRetry(() => pub.readContract({ address: V4, abi, functionName: "isPaid", args: [id] }), "isPaid"));
      if (!paidFlags.every(Boolean)) throw new Error(`set ${s}: partially paid state — manual intervention needed`);
      const head = await withRetry(() => pub.getBlockNumber(), "blockNumber");
      let ev;
      for (let back = 0n; back < 6000n && !ev; back += 1000n) {
        const toB = head - back;
        const fromB = toB - 999n;
        const logs = await withRetry(() => pub.getLogs({ address: V4, event: abi.find((x) => x.name === "NetSettled"), fromBlock: fromB, toBlock: toB }), "getLogs");
        ev = logs.find((l) => l.args.setHash === setHash);
      }
      if (!ev) throw new Error(`set ${s}: all paid but NetSettled log not found in last 6000 blocks`);
      if (Number(ev.args.invoiceCount) !== PER_SET) throw new Error(`set ${s}: recovered NetSettled count mismatch`);
      const contractBal = await pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [V4] });
      if (contractBal !== 0n) throw new Error(`set ${s}: custody invariant broken (${contractBal})`);
      results.sets.push({
        set: s, tx: ev.transactionHash, block: ev.blockNumber.toString(), gas: "recovered",
        payments: PER_SET, gross: ev.args.gross.toString(), netMoved: ev.args.netMoved.toString(),
        createTxs: results.inFlight[s].createTxs, settler: "recovered",
      });
      delete results.inFlight[s];
      save();
      console.log(`g${GROUP} set ${s} RECOVERED settled tx=${ev.transactionHash.slice(0, 14)}… block=${ev.blockNumber}`);
      continue;
    }
    await rebalance();
    const [parties, nets, gross, netMoved] = await withRetry(
      () => pub.readContract({ address: V4, abi, functionName: "previewNet", args: [ids, payers] }), "previewNet");
    const expiry = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const consents = []; const signatures = [];
    for (let k = 0; k < parties.length; k++) {
      if (nets[k] < 0n) {
        const debtor = byAddr.get(parties[k].toLowerCase());
        const debit = -nets[k];
        consents.push({ setHash, maxDebit: debit, expiry });
        signatures.push(await signConsent(debtor, setHash, debit, expiry));
      }
    }
    const settler = actors[s % actors.length];
    const { hash, gasUsed, block, logs } = await send(settler, {
      address: V4, abi, functionName: "settleNet", args: [ids, payers, consents, signatures],
    }, 15_000_000n);
    const [settled] = parseEventLogs({ abi, logs, eventName: "NetSettled" });
    if (!settled || Number(settled.args.invoiceCount) !== PER_SET) throw new Error(`set ${s}: NetSettled mismatch`);
    if (settled.args.setHash !== setHash) throw new Error(`set ${s}: setHash mismatch (local vs event)`);
    if (settled.args.gross !== gross || settled.args.netMoved !== netMoved) throw new Error(`set ${s}: preview/event mismatch`);
    const paid = await pub.readContract({ address: V4, abi, functionName: "isPaid", args: [ids[64]] });
    if (!paid) throw new Error(`set ${s}: invoice ${ids[64]} not Paid`);
    const contractBal = await pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [V4] });
    if (contractBal !== 0n) throw new Error(`set ${s}: contract holds funds (${contractBal}) — custody invariant broken`);

    results.sets.push({
      set: s, tx: hash, block: block.toString(), gas: gasUsed.toString(),
      payments: PER_SET, gross: gross.toString(), netMoved: netMoved.toString(),
      createTxs: results.inFlight[s].createTxs, settler: settler.address,
    });
    delete results.inFlight[s];
    save();
    const total = results.sets.reduce((a, x) => a + x.payments, 0);
    const elapsedMin = (Date.now() - runStart) / 60000;
    const rate = total / Math.max(elapsedMin, 0.01);
    console.log(`g${GROUP} set ${s} settled tx=${hash.slice(0, 14)}… block=${block} gross=${gross} netMoved=${netMoved} cumulative=${total} (${((Date.now() - t0) / 1000).toFixed(1)}s, ${rate.toFixed(0)} pay/min)`);
  }

  const totalPayments = results.sets.reduce((a, x) => a + x.payments, 0);
  const totalGross = results.sets.reduce((a, x) => a + BigInt(x.gross), 0n);
  const totalNet = results.sets.reduce((a, x) => a + BigInt(x.netMoved), 0n);
  results.totals = {
    payments: totalPayments, settlements: results.sets.length,
    grossUnits: totalGross.toString(), netMovedUnits: totalNet.toString(),
    finishedAt: new Date().toISOString(),
  };
  save();
  console.log(`DONE g${GROUP}: ${totalPayments} payments in ${results.sets.length} settlements, gross=${totalGross} units, netMoved=${totalNet} units`);
}

main().catch((e) => { console.error(`EPOCH2 g${GROUP} FAILED:`, e.shortMessage || e.message); console.error(e.stack); process.exit(1); });
