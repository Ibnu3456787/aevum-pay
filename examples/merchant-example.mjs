#!/usr/bin/env node
/**
 * Merchant example — @aevum-pay/sdk on QDay Aevum testnet (44005).
 *
 *   node merchant-example.mjs
 *
 * Flow: merchant creates an invoice → buyer pays with an exact-amount
 * approval → verify the Paid event, status and balances → a second invoice
 * paid gaslessly: buyer signs EIP-3009 off-chain, merchant relays it.
 * Amounts are tiny (0.002 / 0.0015 tUSD8). Testnet only; throwaway keys
 * (see _sdk-shared.mjs). Every SDK write is simulated before broadcast.
 */
import { parseEventLogs } from "viem";
import { InvoiceStatus, aevumPayAbi, invoiceStatusLabel } from "@aevum-pay/sdk";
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
const merchant = clientFor(actors.merchant);
const customer = clientFor(actors.customer);
console.log(`merchant ${actors.merchant.address}\ncustomer ${actors.customer.address}`);

step("1. merchant creates an invoice (0.002 tUSD8)");
const created = await merchant.createInvoice({ amount: tusd8("0.002"), memo: "sdk merchant example: order-1" });
console.log(`invoiceId ${created.invoiceId}\ncreate tx ${txUrl(created.hash)}`);
const inv = await merchant.invoiceOf(created.invoiceId);
check(inv.creator === actors.merchant.address, "invoice creator is the merchant");
check(inv.amount === tusd8("0.002"), "invoice amount is 0.002 tUSD8");
check(inv.status === InvoiceStatus.Open, `invoice status is Open (${invoiceStatusLabel(inv.status)})`);

step("2. buyer pays (SDK approves the exact amount, then pays)");
const merchantBefore = await merchant.tokenBalance(actors.merchant.address);
const customerBefore = await customer.tokenBalance(actors.customer.address);
const paid = await customer.pay(created.invoiceId);
if (paid.approval) console.log(`approve tx ${txUrl(paid.approval.hash)}`);
console.log(`pay tx ${txUrl(paid.hash)} (gasUsed ${paid.gasUsed})`);

step("3. verify Paid event, status, balances");
const [paidLog] = parseEventLogs({ abi: aevumPayAbi, logs: paid.receipt.logs, eventName: "Paid" });
check(paidLog?.args.invoiceId === created.invoiceId, "Paid event emitted for the invoice");
check(paidLog?.args.payer === actors.customer.address, "Paid event payer is the customer");
check(paidLog?.args.amount === tusd8("0.002"), "Paid event amount is 0.002 tUSD8");
check((await merchant.statusOf(created.invoiceId)) === InvoiceStatus.Paid, "statusOf == Paid");
check(
  (await merchant.tokenBalance(actors.merchant.address)) - merchantBefore === tusd8("0.002"),
  "merchant balance +0.002 tUSD8",
);
check(
  customerBefore - (await customer.tokenBalance(actors.customer.address)) === tusd8("0.002"),
  "customer balance -0.002 tUSD8",
);
check((await merchant.custodyBalance()) === 0n, "contract holds 0 tUSD8 (non-custodial)");

step("4. gasless payment: buyer signs EIP-3009, merchant relays");
const created2 = await merchant.createInvoice({ amount: tusd8("0.0015"), memo: "sdk merchant example: gasless" });
console.log(`invoiceId ${created2.invoiceId}\ncreate tx ${txUrl(created2.hash)}`);
check((await customer.tokenAllowance(actors.customer.address)) === 0n, "customer allowance is 0 (no approval needed for EIP-3009)");
const auth = await customer.signPaymentAuthorization({ invoiceId: created2.invoiceId });
console.log(`buyer signed ReceiveWithAuthorization (nonce bound to invoice, value ${formatTusd8(auth.value)} tUSD8)`);
const merchantBefore2 = await merchant.tokenBalance(actors.merchant.address);
const relayed = await merchant.payWithAuthorization(created2.invoiceId, auth);
console.log(`relay tx ${txUrl(relayed.hash)} (gasUsed ${relayed.gasUsed}, paid by merchant)`);
check((await merchant.statusOf(created2.invoiceId)) === InvoiceStatus.Paid, "gasless invoice statusOf == Paid");
check(
  (await merchant.tokenBalance(actors.merchant.address)) - merchantBefore2 === tusd8("0.0015"),
  "merchant balance +0.0015 tUSD8",
);
check((await merchant.custodyBalance()) === 0n, "contract still holds 0 tUSD8");

printResult({
  example: "merchant",
  createTx: created.hash,
  approveTx: paid.approval?.hash ?? null,
  payTx: paid.hash,
  invoiceId: created.invoiceId,
  gaslessCreateTx: created2.hash,
  gaslessPayTx: relayed.hash,
  gaslessInvoiceId: created2.invoiceId,
});
