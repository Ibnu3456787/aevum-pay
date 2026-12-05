import type { Address, Hex, TransactionReceipt } from "viem";

/** On-chain invoice status codes (`AevumPayV2.Status`). `Expired` is computed, never stored. */
export const InvoiceStatus = {
  Open: 0,
  Paid: 1,
  Refunded: 2,
  Cancelled: 3,
  Expired: 4,
} as const;

export type InvoiceStatusCode = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];

export const INVOICE_STATUS_LABELS: Record<InvoiceStatusCode, string> = {
  0: "Open",
  1: "Paid",
  2: "Refunded",
  3: "Cancelled",
  4: "Expired",
};

/** Decoded `invoiceOf` result. Amounts are tUSD8 base units (6 decimals). */
export interface Invoice {
  creator: Address;
  payer: Address;
  amount: bigint;
  /** Unix seconds; 0 = no expiry. */
  dueAt: bigint;
  /** Unix seconds; 0 until paid. */
  paidAt: bigint;
  status: InvoiceStatusCode;
  memo: string;
  pqAttestationHash: Hex;
}

/** Decoded `agentOf` result. Amounts are tUSD8 base units (6 decimals). */
export interface Agent {
  owner: Address;
  agentAddress: Address;
  name: string;
  spendLimit: bigint;
  spent: bigint;
  /** Unix seconds. */
  expiry: bigint;
  revoked: boolean;
  allowlistOnly: boolean;
  /** V3 only: delegating parent agent (zero address = top-level). */
  parent?: Address;
  /** V3 only: kill-switch guardian (zero address = none). */
  guardian?: Address;
  /** V3 only: delegation depth (0 = top-level). */
  depth?: number;
  /** V4 only: per-payment auto-approve limit (0 = approval queue disabled). */
  autoApproveLimit?: bigint;
}

/** Approval-request lifecycle codes (`AevumPayV4.ApprovalStatus`). */
export const ApprovalStatus = {
  Pending: 0,
  Approved: 1,
  Rejected: 2,
  Cancelled: 3,
} as const;

export type ApprovalStatusCode = (typeof ApprovalStatus)[keyof typeof ApprovalStatus];

/** Decoded `approvalRequestOf` result (V4). */
export interface ApprovalRequest {
  invoiceId: Hex;
  agent: Address;
  /** Root owner who may approve/reject. */
  owner: Address;
  /** Unix seconds; the request is void after this. */
  expiresAt: bigint;
  status: ApprovalStatusCode;
}

/** Decoded `planOf` result (AevumSubscriptions). */
export interface SubscriptionPlan {
  merchant: Address;
  /** Per-period amount, tUSD8 base units. */
  amount: bigint;
  intervalSeconds: bigint;
  memo: string;
  active: boolean;
}

/** Decoded `subscriptionOf` result (AevumSubscriptions). */
export interface Subscription {
  planId: bigint;
  /** Funds source: the human subscriber, or the agent's owner for agent-funded subs. */
  subscriber: Address;
  /** Agent key for agent-funded subscriptions; zero address for human subs. */
  agent: Address;
  periodsPaid: number;
  /** 0 = until cancelled. */
  maxPeriods: number;
  /** Unix seconds when the next period becomes collectable. */
  nextDueAt: bigint;
  active: boolean;
}

/** One net debtor's capped EIP-712 consent to a netting set. */
export interface NetConsent {
  /** `netSetHash(invoiceIds, payers)` — binds the exact ordered set. */
  setHash: Hex;
  /** Maximum net debit the signer accepts, in tUSD8 base units. */
  maxDebit: bigint;
  /** Unix seconds after which the consent is void. */
  expiry: bigint;
}

/** A consent plus its signature, ready for `settleNet`. */
export interface SignedNetConsent {
  /** The net debtor who signed. Consents are consumed in parties order. */
  debtor: Address;
  consent: NetConsent;
  signature: Hex;
}

/** Decoded `previewNet` result, enriched with debtor/creditor breakdowns. */
export interface NetPreview {
  /** Parties in first-seen order (per invoice: creator, then payer). */
  parties: Address[];
  /** Per-party net (credits − debits), aligned with `parties`. Sums to zero. */
  nets: bigint[];
  /** Sum of all invoice amounts in the set. */
  gross: bigint;
  /** Total token amount that would actually move (sum of positive nets). */
  netMoved: bigint;
  /** `netSetHash(invoiceIds, payers)` — what consents sign. */
  setHash: Hex;
  /** Parties with a negative net, in parties order — each needs one consent. */
  debtors: { address: Address; debit: bigint }[];
  /** Parties with a positive net, in parties order. */
  creditors: { address: Address; credit: bigint }[];
}

/** Result of a confirmed write. */
export interface TxResult {
  hash: Hex;
  receipt: TransactionReceipt;
  gasUsed: bigint;
  blockNumber: bigint;
}

/** Result of `createInvoice`: the new invoice id plus the transaction proof. */
export interface CreateInvoiceResult extends TxResult {
  invoiceId: Hex;
}

/** EIP-3009 `ReceiveWithAuthorization` parts, ready for `payWithAuthorization`. */
export interface PaymentAuthorization {
  from: Address;
  /** Must be the AevumPay contract. */
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  /** Must be `authorizationNonce(invoiceId)`. */
  nonce: Hex;
  v: number;
  r: Hex;
  s: Hex;
}
