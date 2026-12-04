/**
 * @aevum-pay/sdk — TypeScript SDK for AevumPay on QDay Aevum testnet (44005).
 *
 * Stablecoin (tUSD8) invoice payments for humans and AI agents: invoices,
 * gasless EIP-3009 payments, capped agent spending, batch payments, and
 * non-custodial multilateral netting. The contract never holds funds.
 *
 * Quickstart:
 *
 *   import { createAevumPayClient, tusd8 } from "@aevum-pay/sdk";
 *   import { privateKeyToAccount } from "viem/accounts";
 *
 *   const merchant = createAevumPayClient({ account: privateKeyToAccount(MERCHANT_KEY) });
 *   const { invoiceId } = await merchant.createInvoice({ amount: tusd8("0.002"), memo: "order-1" });
 *
 *   const buyer = merchant.withAccount(privateKeyToAccount(BUYER_KEY));
 *   await buyer.pay(invoiceId);
 */
export * from "./abi";
export * from "./chain";
export * from "./client";
export * from "./logs";
export * from "./types";
