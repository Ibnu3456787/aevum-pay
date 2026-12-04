#!/usr/bin/env node
/**
 * Netting example — @aevum-pay/sdk on QDay Aevum testnet (44005).
 *
 *   node netting-example.mjs
 *
 * Four parties, six invoices, gross 0.017 tUSD8 — settled multilaterally so
 * only 0.004 actually moves (B → A 0.003, D → C 0.001), directly debtor →
 * creditor. The contract never holds funds. Each net debtor signs an EIP-712
 * consent capped at exactly their net debit.
 *
 *   inv1  A bills B 0.005      inv4  D bills B 0.002
 *   inv2  B bills C 0.004      inv5  A bills D 0.001
 *   inv3  C bills A 0.003      inv6  C bills D 0.002
 *
 *   nets: A +0.003 · B −0.003 · C +0.001 · D −0.001
 *
 * Testnet only; throwaway keys (see _sdk-shared.mjs).
 */
import { parseEventLogs } from "viem";
import { InvoiceStatus, aevumPayAbi } from "@aevum-pay/sdk";
import {
  check,
  clientFor,
  formatTusd8,
  fundActors,
  loadActors,
  printResult,
  step,
  txUrl,
  tusd8,
} from "./_sdk-shared.mjs";

const actors = loadActors();
await fundActors(actors);
const A = clientFor(actors.partyA);
const B = clientFor(actors.partyB);
const C = clientFor(actors.partyC);
const D = clientFor(actors.partyD);
const parties = [
  ["A", actors.partyA, A],
  ["B", actors.partyB, B],
  ["C", actors.partyC, C],
  ["D", actors.partyD, D],
];
for (const [label, account] of parties) console.log(`party ${label} ${account.address}`);

step("1. create six invoices (gross 0.017 tUSD8)");
const plan = [
  // [creatorClient, amount, designated payer, memo]
  [A, "0.005", actors.partyB, "netting inv1: B owes A"],
  [B, "0.004", actors.partyC, "netting inv2: C owes B"],
  [C, "0.003", actors.partyA, "netting inv3: A owes C"],
  [D, "0.002", actors.partyB, "netting inv4: B owes D"],
  [A, "0.001", actors.partyD, "netting inv5: D owes A"],
  [C, "0.002", actors.partyD, "netting inv6: D owes C"],
];
const invoiceIds = [];
const payers = [];
const createTxs = [];
for (const [creator, amount, payer, memo] of plan) {
  const created = await creator.createInvoice({ amount: tusd8(amount), memo });
  invoiceIds.push(created.invoiceId);
  payers.push(payer.address);
  createTxs.push(created.hash);
  console.log(`  ${memo}: ${created.invoiceId} tx ${txUrl(created.hash)}`);
}

step("2. previewNet — same validation settlement runs");
const preview = await A.previewNet(invoiceIds, payers);
console.log(`setHash ${preview.setHash}`);
console.log(`gross ${formatTusd8(preview.gross)} · netMoved ${formatTusd8(preview.netMoved)}`);
for (let i = 0; i < preview.parties.length; i++) {
  const label = parties.find(([, a]) => a.address === preview.parties[i])[0];
  console.log(`  party ${label}: net ${formatTusd8(preview.nets[i])} tUSD8`);
}
check(preview.gross === tusd8("0.017"), "gross == 0.017");
check(preview.netMoved === tusd8("0.004"), "netMoved == 0.004 (76% less value moves)");
check(preview.debtors.length === 2, "two net debtors (B, D) — two consents needed");
check(preview.nets.reduce((a, b) => a + b, 0n) === 0n, "nets sum to zero");

step("3. debtors sign capped EIP-712 consents, approve exact debits, settle");
const balancesBefore = new Map();
for (const [label, account] of parties) balancesBefore.set(label, await A.tokenBalance(account.address));
const settled = await A.settleNetWithSigners({
  invoiceIds,
  payers,
  signers: new Map(parties.map(([, account]) => [account.address, account])),
});
for (const approval of settled.approvals) console.log(`  debtor approval tx ${txUrl(approval.hash)}`);
console.log(`settleNet tx ${txUrl(settled.hash)} (gasUsed ${settled.gasUsed})`);

step("4. verify NetSettled, statuses, balance deltas");
const [netLog] = parseEventLogs({ abi: aevumPayAbi, logs: settled.receipt.logs, eventName: "NetSettled" });
check(netLog?.args.setHash === preview.setHash, "NetSettled setHash matches preview");
check(netLog?.args.gross === tusd8("0.017"), "NetSettled gross == 0.017");
check(netLog?.args.netMoved === tusd8("0.004"), "NetSettled netMoved == 0.004");
check(netLog?.args.invoiceCount === 6n, "NetSettled invoiceCount == 6");
for (const id of invoiceIds) {
  check((await A.statusOf(id)) === InvoiceStatus.Paid, `invoice ${id.slice(0, 10)}… Paid`);
}
for (const [label, account] of parties) {
  const delta = (await A.tokenBalance(account.address)) - balancesBefore.get(label);
  const expected = preview.nets[preview.parties.indexOf(account.address)];
  check(delta === expected, `party ${label} balance delta == net (${formatTusd8(delta)})`);
}
check((await A.custodyBalance()) === 0n, "contract holds 0 tUSD8 (non-custodial clearing)");

printResult({
  example: "netting",
  createTxs,
  invoiceIds,
  setHash: preview.setHash,
  gross: preview.gross.toString(),
  netMoved: preview.netMoved.toString(),
  approvalTxs: settled.approvals.map((a) => a.hash),
  settleNetTx: settled.hash,
});
