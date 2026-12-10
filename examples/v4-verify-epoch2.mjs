#!/usr/bin/env node
/**
 * Independent verification of the V4 epoch-2 run (10 Dec 2026): re-reads
 * every NetSettled event emitted by AevumPayV4 from the epoch-2 window
 * (block 5,324,600 → head) directly from chain, sums
 * invoiceCount/gross/netMoved, cross-checks both group results files,
 * verifies custody-zero, and spot-checks that sampled created invoices
 * are Paid. Chain is the source of truth; files are the claim.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseAbiItem, parseEventLogs } from "viem";

const RPC = "https://rpc-test.qday.info";
const V4 = "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const FROM_BLOCK = 5324600n;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 30000, retryCount: 1, retryDelay: 1000 }) });

async function withRetry(fn, label = "rpc") {
  let last;
  for (let i = 0; i < 10; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const m = `${e.shortMessage || ""} ${e.message || ""}`;
      if (/reverted/i.test(m)) throw e;
      if (!/timed out|timeout|fetch failed|ECONN|socket|502|503|504|429/i.test(m)) throw e;
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
    }
  }
  throw last;
}

const groups = [0, 1].map((g) => JSON.parse(readFileSync(new URL(`../tools/v4-epoch2-g${g}-results.json`, import.meta.url), "utf8")));
const head = await withRetry(() => pub.getBlockNumber(), "blockNumber");

const ev = parseAbiItem("event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)");
let logs = [];
for (let from = FROM_BLOCK; from <= head; from += 1000n) {
  const to = from + 999n > head ? head : from + 999n;
  logs.push(...await withRetry(() => pub.getLogs({ address: V4, event: ev, fromBlock: from, toBlock: to }), "getLogs"));
}
const chainPayments = logs.reduce((a, l) => a + Number(l.args.invoiceCount), 0);
const chainGross = logs.reduce((a, l) => a + l.args.gross, 0n);
const chainNet = logs.reduce((a, l) => a + l.args.netMoved, 0n);

const fileSets = groups.flatMap((g) => g.sets);
const filePayments = fileSets.reduce((a, x) => a + x.payments, 0);
const fileGross = fileSets.reduce((a, x) => a + BigInt(x.gross), 0n);
const fileNet = fileSets.reduce((a, x) => a + BigInt(x.netMoved), 0n);
const chainTxs = new Set(logs.map((l) => l.transactionHash.toLowerCase()));
const fileTxs = new Set(fileSets.map((x) => x.tx.toLowerCase()));
const missing = [...fileTxs].filter((t) => !chainTxs.has(t));
const extraOnChain = [...chainTxs].filter((t) => !fileTxs.has(t));

// Per-tx exact cross-check: every file set's gross/netMoved/count matches chain.
const byTx = new Map(logs.map((l) => [l.transactionHash.toLowerCase(), l]));
let mismatches = 0;
for (const s of fileSets) {
  const l = byTx.get(s.tx.toLowerCase());
  if (!l || Number(l.args.invoiceCount) !== s.payments || l.args.gross !== BigInt(s.gross) || l.args.netMoved !== BigInt(s.netMoved) || l.blockNumber.toString() !== s.block) mismatches++;
}

const bal = await withRetry(() => pub.readContract({ address: TUSD8, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [V4] }), "balanceOf");

// Spot-check: invoices from 3 sampled create txs (first/middle/last set) are Paid.
const abi = parseAbi([
  "function isPaid(bytes32 invoiceId) view returns (bool)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
]);
const samples = [fileSets[0], fileSets[Math.floor(fileSets.length / 2)], fileSets[fileSets.length - 1]];
let sampledInvoices = 0, sampledPaid = 0;
for (const s of samples) {
  for (const ctx of s.createTxs.slice(0, 2)) {
    const rc = await withRetry(() => pub.getTransactionReceipt({ hash: ctx }), "receipt");
    const evs = parseEventLogs({ abi, logs: rc.logs, eventName: "InvoiceCreated" });
    for (const e of evs.slice(0, 3)) {
      sampledInvoices++;
      if (await withRetry(() => pub.readContract({ address: V4, abi, functionName: "isPaid", args: [e.args.invoiceId] }), "isPaid")) sampledPaid++;
    }
  }
}

console.log(JSON.stringify({
  headBlock: head.toString(),
  window: { fromBlock: FROM_BLOCK.toString(), toBlock: head.toString() },
  chain: { settlements: logs.length, payments: chainPayments, grossUnits: chainGross.toString(), netMovedUnits: chainNet.toString() },
  file: { settlements: fileSets.length, payments: filePayments, grossUnits: fileGross.toString(), netMovedUnits: fileNet.toString() },
  perGroup: groups.map((g) => ({ group: g.group, sets: g.sets.length, payments: g.sets.reduce((a, x) => a + x.payments, 0) })),
  fileTxsMissingOnChain: missing,
  chainTxsNotInFile: extraOnChain,
  perTxMismatches: mismatches,
  contractTusd8Balance: bal.toString(),
  sampledInvoices, sampledPaid,
  firstSettleTx: logs[0]?.transactionHash, firstSettleBlock: logs[0]?.blockNumber?.toString(),
  lastSettleTx: logs[logs.length - 1]?.transactionHash, lastSettleBlock: logs[logs.length - 1]?.blockNumber?.toString(),
  match: chainPayments === filePayments && chainGross === fileGross && chainNet === fileNet && missing.length === 0 && extraOnChain.length === 0 && mismatches === 0 && bal === 0n && sampledPaid === sampledInvoices,
}, null, 2));
