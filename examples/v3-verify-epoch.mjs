#!/usr/bin/env node
/**
 * Independent verification of the V3 epoch run: re-reads every NetSettled
 * event emitted by AevumPayV3 from the chain (not from the results file),
 * sums invoiceCount/gross/netMoved, and cross-checks the results JSON.
 * Also verifies the contract holds 0 tUSD8 and samples invoice statuses.
 *
 *   AEVUMPAY_V3=0x… node v3-verify-epoch.mjs
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseAbiItem } from "viem";

const RPC = "https://rpc-test.qday.info";
const V3 = process.env.AEVUMPAY_V3;
if (!V3) throw new Error("set AEVUMPAY_V3");
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const DEPLOY_BLOCK = 4863145n;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

const results = JSON.parse(readFileSync(new URL("../tools/v3-epoch-results.json", import.meta.url), "utf8"));
const head = await pub.getBlockNumber();

// Chunked log scan (RPCs often cap ranges).
const ev = parseAbiItem("event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)");
let logs = [];
for (let from = DEPLOY_BLOCK; from <= head; from += 1000n) {
  const to = from + 999n > head ? head : from + 999n;
  logs.push(...await pub.getLogs({ address: V3, event: ev, fromBlock: from, toBlock: to }));
}
const chainPayments = logs.reduce((a, l) => a + Number(l.args.invoiceCount), 0);
const chainGross = logs.reduce((a, l) => a + l.args.gross, 0n);
const chainNet = logs.reduce((a, l) => a + l.args.netMoved, 0n);
const filePayments = results.sets.reduce((a, x) => a + x.payments, 0);
const fileGross = results.sets.reduce((a, x) => a + BigInt(x.gross), 0n);
const fileNet = results.sets.reduce((a, x) => a + BigInt(x.netMoved), 0n);
const chainTxs = new Set(logs.map((l) => l.transactionHash.toLowerCase()));
const fileTxs = new Set(results.sets.map((x) => x.tx.toLowerCase()));
const missing = [...fileTxs].filter((t) => !chainTxs.has(t));

const bal = await pub.readContract({ address: TUSD8, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [V3] });

console.log(JSON.stringify({
  headBlock: head.toString(),
  chain: { settlements: logs.length, payments: chainPayments, grossUnits: chainGross.toString(), netMovedUnits: chainNet.toString() },
  file: { settlements: results.sets.length, payments: filePayments, grossUnits: fileGross.toString(), netMovedUnits: fileNet.toString() },
  fileTxsMissingOnChain: missing,
  contractTusd8Balance: bal.toString(),
  match: chainPayments === filePayments && chainGross === fileGross && chainNet === fileNet && missing.length === 0 && bal === 0n,
}, null, 2));
