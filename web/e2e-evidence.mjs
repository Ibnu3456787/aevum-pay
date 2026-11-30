// Collect on-chain evidence from the local anvil E2E runs.
// Fetches ALL AevumPay logs once, decodes them per event, and records tx
// receipts (gas used) — including the gasless (relayer-submitted) txs.
// Writes e2e-evidence.json next to this file.
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, formatUnits, parseEventLogs } from "viem";

const saved = JSON.parse(readFileSync(new URL("./e2e-contracts.json", import.meta.url), "utf8"));
const payArt = JSON.parse(readFileSync(new URL("../contracts/out/AevumPay.sol/AevumPay.json", import.meta.url), "utf8"));
const chain = { id: 31337, name: "Local (anvil)", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } } };
const client = createPublicClient({ chain, transport: http("http://127.0.0.1:8545") });
const pay = saved.aevumPay;
const fromBlock = BigInt(saved.deployBlock);

const allLogs = await client.getLogs({ address: pay, fromBlock, toBlock: "latest" });
const byEvent = (name) => parseEventLogs({ abi: payArt.abi, logs: allLogs, eventName: name });
const paid = byEvent("Paid");
const created = byEvent("InvoiceCreated");
const agentPay = byEvent("AgentPayment");
const refunded = byEvent("Refunded");
const cancelled = byEvent("InvoiceCancelled");
const registered = byEvent("AgentRegistered");
const revoked = byEvent("AgentRevoked");

const txHashes = [...new Set(allLogs.map((l) => l.transactionHash))];
const receipts = [];
for (const h of txHashes) {
  const rc = await client.getTransactionReceipt({ hash: h });
  receipts.push({ hash: h, from: rc.from, gasUsed: rc.gasUsed.toString(), status: rc.status });
}
const gasless = receipts.filter((r) => r.from.toLowerCase() === "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
const totalGas = receipts.reduce((s, r) => s + BigInt(r.gasUsed), 0n);
const volume = paid.reduce((s, l) => s + (l.args.amount ?? 0n), 0n);

const out = {
  network: "local anvil (chain 31337) + MockUSD8 — fork-equivalent E2E, NOT testnet",
  contracts: saved,
  totals: {
    invoicesCreated: created.length,
    paid: paid.length,
    agentPayments: agentPay.length,
    agentsRegistered: registered.length,
    agentsRevoked: revoked.length,
    refunded: refunded.length,
    cancelled: cancelled.length,
    volumeTusd8: formatUnits(volume, 6),
    transactions: txHashes.length,
    totalGasUsed: totalGas.toString(),
    gaslessRelaySubmissions: gasless.length,
  },
  samplePaid: paid.slice(0, 5).map((l) => ({ invoiceId: l.args.invoiceId, payer: l.args.payer, amount: formatUnits(l.args.amount ?? 0n, 6), tx: l.transactionHash, block: l.blockNumber.toString() })),
  sampleGaslessRelayTx: gasless.slice(0, 5).map((r) => ({ hash: r.hash, gasUsed: r.gasUsed, status: r.status })),
  sampleAgentPayments: agentPay.slice(0, 5).map((l) => ({ invoiceId: l.args.invoiceId, agent: l.args.agent, owner: l.args.owner, amount: formatUnits(l.args.amount ?? 0n, 6), tx: l.transactionHash })),
};
writeFileSync(new URL("./e2e-evidence.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out.totals, null, 2));
console.log("sample gasless:", JSON.stringify(out.sampleGaslessRelayTx.slice(0, 3)));
console.log("sample agent pay:", JSON.stringify(out.sampleAgentPayments.slice(0, 2)));
