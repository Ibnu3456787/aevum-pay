#!/usr/bin/env node
/**
 * Pay an Aevum Pay invoice over HTTP 402 (x402) with a gasless EIP-3009
 * signature. The payer needs tUSD8 only — the app's relayer settles.
 *
 * Usage:
 *   PAYER_PRIVATE_KEY=0x… node x402-pay.mjs <invoiceId> [baseUrl]
 *   baseUrl default https://aevum-jmjprdj90-james-projects-319fda44.vercel.app
 *
 * Flow: GET /api/x402/invoice/<id> -> 402 + requirements -> sign
 * ReceiveWithAuthorization -> POST with X-PAYMENT -> on-chain receipt.
 */
import { privateKeyToAccount } from "viem/accounts";

const invoiceId = process.argv[2];
const base = (process.argv[3] || "https://aevum-jmjprdj90-james-projects-319fda44.vercel.app").replace(/\/$/, "");
if (!invoiceId) throw new Error("usage: PAYER_PRIVATE_KEY=0x… node x402-pay.mjs <invoiceId> [baseUrl]");
const key = process.env.PAYER_PRIVATE_KEY;
if (!key) throw new Error("set PAYER_PRIVATE_KEY (throwaway testnet key holding tUSD8)");
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);

const url = `${base}/api/x402/invoice/${invoiceId}`;
const first = await fetch(url);
const firstBody = await first.json();
if (first.status === 200 && firstBody.paid) {
  console.log("Already paid. Receipt:", JSON.stringify(firstBody.receipt, null, 2));
  process.exit(0);
}
if (first.status !== 402) throw new Error(`expected 402, got ${first.status}: ${JSON.stringify(firstBody)}`);

const req = firstBody.accepts[0];
const { nonce, validAfter, validBefore } = req.extra;
console.log(`402: pay ${req.amount} tUSD8 base units to merchant ${req.extra.merchant} for "${req.extra.memo}"`);

const signature = await account.signTypedData({
  domain: { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: req.asset },
  types: {
    ReceiveWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  },
  primaryType: "ReceiveWithAuthorization",
  message: {
    from: account.address,
    to: req.payTo,
    value: BigInt(req.amount),
    validAfter: BigInt(validAfter),
    validBefore: BigInt(validBefore),
    nonce,
  },
});

const payload = Buffer.from(JSON.stringify({
  from: account.address,
  validAfter: String(validAfter),
  validBefore: String(validBefore),
  signature,
})).toString("base64");

const settled = await fetch(url, { method: "POST", headers: { "X-PAYMENT": payload } });
const settledBody = await settled.json();
if (!settled.ok) throw new Error(`settlement failed ${settled.status}: ${JSON.stringify(settledBody)}`);
console.log("Paid. Settlement:", settled.headers.get("x-payment-response"));
console.log("Receipt:", JSON.stringify(settledBody.receipt, null, 2));
console.log(`Explorer: https://explorer-test.qday.info/tx/${settledBody.txHash}`);
