#!/usr/bin/env node
/**
 * AevumPayV3 epoch run (4 Dec 2026): live testnet netting at epoch scale.
 * 96 sets × 128 invoices = 12,288 payments netted on chain 44005, settled
 * through AevumPayV3.settleNet with real txs only. Every settle is simulated
 * (eth_call + estimateGas) before broadcast and verified from its NetSettled
 * event + invoice status spot-checks. Receipts are appended to
 * ../tools/v3-epoch-results.json after each set; reruns skip completed sets
 * and reuse already-created invoices of an in-flight set.
 *
 *   AEVUMPAY_V3=0x… node v3-epoch-run.mjs
 *
 * Testnet only. Keys are throwaways in ~/workspace/qday-aevum/keys/ (never
 * printed). Gas price 2,000,000 wei (chain baseFee is 7 wei; blocks are empty).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  createPublicClient, http, parseAbi, parseEventLogs, encodeFunctionData, keccak256,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const V3 = process.env.AEVUMPAY_V3;
if (!V3) throw new Error("set AEVUMPAY_V3");
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const SETS = 96;
const PER_SET = 128;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

async function withRetry(fn, label = "rpc") {
  let last;
  for (let i = 0; i < 8; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/reverted/i.test(m)) throw e; // contract reverts are final, never retry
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
const scaleKeys = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v2-actors-scale.json`, "utf8"));
const actors = [deployer, buyer,
  ...Object.values(baseActors).map((k) => privateKeyToAccount(k)),
  ...Object.values(scaleKeys).map((k) => privateKeyToAccount(k))];
const byAddr = new Map(actors.map((a) => [a.address.toLowerCase(), a]));

const abi = parseAbi([
  "function createInvoicesBatch(uint256[] amounts, string[] memos, uint64 dueAt) returns (bytes32[])",
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function netSetHash(bytes32[] invoiceIds, address[] payers) view returns (bytes32)",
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

const resultsPath = new URL("../tools/v3-epoch-results.json", import.meta.url);
let results = existsSync(resultsPath)
  ? JSON.parse(readFileSync(resultsPath, "utf8"))
  : { contract: V3, chainId: 44005, sets: [], inFlight: {} };
const save = () => writeFileSync(resultsPath, JSON.stringify(results, null, 2));

async function send(account, call, gasFloor = 600_000n) {
  const data = encodeFunctionData(call);
  const est = await withRetry(() => pub.estimateGas({ to: call.address, data, account: account.address }), "estimateGas");
  const gas = est * 2n > gasFloor ? est * 2n : gasFloor;
  if (gas > 29_000_000n) throw new Error(`gas estimate too high: ${gas}`);
  const nonce = await withRetry(() => pub.getTransactionCount({ address: account.address, blockTag: "pending" }), "nonce");
  const raw = await account.signTransaction({ to: call.address, data, gas, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  for (let i = 0; i < 10; i++) {
    try { await pub.sendRawTransaction({ serializedTransaction: raw }); break; }
    catch (e) {
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/already known|already imported|nonce too low/i.test(m)) break;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504/i.test(m)) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  const rc = await withRetry(() => pub.waitForTransactionReceipt({ hash, timeout: 240000 }), "receipt");
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber, logs: rc.logs };
}

async function signConsent(account, setHash, maxDebit, expiry) {
  return account.signTypedData({
    domain: { name: "AevumPayV3", version: "1", chainId: 44005, verifyingContract: V3 },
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
    const amount = BigInt(2000 + ((i * 37 + s * 11) % 401) - 200);
    plan.push({ creator, payer, amount });
  }
  return plan;
}

async function main() {
  const cid = await pub.getChainId();
  if (cid !== 44005) throw new Error(`wrong chain ${cid}`);
  const tok = await pub.readContract({ address: V3, abi, functionName: "token" });
  if (tok.toLowerCase() !== TUSD8.toLowerCase()) throw new Error(`V3 token mismatch ${tok}`);
  console.log(`V3 ${V3} on chain 44005, ${actors.length} actors, target ${SETS} sets × ${PER_SET} = ${SETS * PER_SET} payments`);

  // Approvals (max) once per actor.
  for (const a of actors) {
    const al = await withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "allowance", args: [a.address, V3] }), "allowance");
    if (al < 10_000_000n) {
      await send(a, { address: TUSD8, abi: erc20, functionName: "approve", args: [V3, 2n ** 256n - 1n] });
      console.log(`approved ${a.address.slice(0, 10)}`);
    }
  }

  const done = new Set(results.sets.map((x) => x.set));
  for (let s = 0; s < SETS; s++) {
    if (done.has(s)) continue;
    const t0 = Date.now();
    const plan = planSet(s);

    // Reuse in-flight creates if a previous run died mid-set.
    let created = results.inFlight[s]?.created;
    if (!created) {
      const byCreator = new Map();
      plan.forEach((p, idx) => {
        if (!byCreator.has(p.creator.address)) byCreator.set(p.creator.address, []);
        byCreator.get(p.creator.address).push({ ...p, idx });
      });
      created = new Array(PER_SET);
      const createTxs = [];
      await Promise.all([...byCreator.entries()].map(async ([addr, items]) => {
        const acct = byAddr.get(addr.toLowerCase());
        const { hash, logs } = await send(acct, {
          address: V3, abi, functionName: "createInvoicesBatch",
          args: [items.map((x) => x.amount), items.map(() => `epoch-${s}`), 0n],
        }, 3_000_000n);
        createTxs.push(hash);
        const evs = parseEventLogs({ abi, logs, eventName: "InvoiceCreated" });
        if (evs.length !== items.length) throw new Error(`set ${s}: expected ${items.length} InvoiceCreated, got ${evs.length}`);
        evs.forEach((ev, k) => { created[items[k].idx] = ev.args.invoiceId; });
      }));
      results.inFlight[s] = { created, createTxs };
      save();
    }

    const ids = created;
    const payers = plan.map((p) => p.payer.address);
    // Rebalance tUSD8 every set: net drift can drain a low-balance actor
    // below its next net debit within a few sets. Aggregate supply is ample;
    // redistribute from the richest actor before settling.
    {
      const bals = await Promise.all(actors.map((a) =>
        withRetry(() => pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a.address] }), "balanceOf")));
      // Donor rotation: repeatedly take from the current richest actor,
      // never more than it can spare above a 60k reserve.
      for (let i = 0; i < actors.length; i++) {
        while (bals[i] < 40_000n) {
          let richest = -1;
          bals.forEach((b, j) => { if (j !== i && (richest < 0 || b > bals[richest])) richest = j; });
          const spare = bals[richest] - 60_000n;
          if (spare <= 0n) throw new Error("rebalance: no donor with spare balance");
          const top = 100_000n - bals[i] < spare ? 100_000n - bals[i] : spare;
          await send(actors[richest], { address: TUSD8, abi: erc20, functionName: "transfer", args: [actors[i].address, top] });
          console.log(`rebalance: ${top} units -> ${actors[i].address.slice(0, 10)}`);
          bals[richest] -= top; bals[i] += top;
        }
      }
    }
    const [parties, nets, gross, netMoved] = await withRetry(
      () => pub.readContract({ address: V3, abi, functionName: "previewNet", args: [ids, payers] }), "previewNet");
    const { encodeAbiParameters } = await import("viem");
    const setHash = keccak256(encodeAbiParameters([{ type: "bytes32[]" }, { type: "address[]" }], [ids, payers]));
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
    // Simulate before broadcast: send() runs estimateGas first, which reverts
    // here if the settlement would fail on-chain.
    const { hash, gasUsed, block, logs } = await send(settler, {
      address: V3, abi, functionName: "settleNet", args: [ids, payers, consents, signatures],
    }, 15_000_000n);
    const [settled] = parseEventLogs({ abi, logs, eventName: "NetSettled" });
    if (!settled || Number(settled.args.invoiceCount) !== PER_SET) throw new Error(`set ${s}: NetSettled mismatch`);
    if (settled.args.setHash !== setHash) throw new Error(`set ${s}: setHash mismatch (local vs event)`);
    if (settled.args.gross !== gross || settled.args.netMoved !== netMoved) throw new Error(`set ${s}: preview/event mismatch`);
    const paid = await pub.readContract({ address: V3, abi, functionName: "isPaid", args: [ids[64]] });
    if (!paid) throw new Error(`set ${s}: invoice ${ids[64]} not Paid`);
    const contractBal = await pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [V3] });
    if (contractBal !== 0n) throw new Error(`set ${s}: contract holds funds (${contractBal}) — custody invariant broken`);

    results.sets.push({
      set: s, tx: hash, block: block.toString(), gas: gasUsed.toString(),
      payments: PER_SET, gross: gross.toString(), netMoved: netMoved.toString(),
      createTxs: results.inFlight[s].createTxs, settler: settler.address,
    });
    delete results.inFlight[s];
    save();
    const total = results.sets.reduce((a, x) => a + x.payments, 0);
    console.log(`set ${s} settled tx=${hash.slice(0, 14)}… block=${block} gross=${gross} netMoved=${netMoved} cumulative=${total} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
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
  console.log(`DONE: ${totalPayments} payments in ${results.sets.length} settlements, gross=${totalGross} units, netMoved=${totalNet} units`);
}

main().catch((e) => { console.error("EPOCH RUN FAILED:", e.shortMessage || e.message); process.exit(1); });
