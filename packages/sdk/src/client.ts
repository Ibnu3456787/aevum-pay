import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  parseEventLogs,
  parseSignature,
  parseUnits,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { aevumPayAbi, aevumPayV3Abi, aevumPayV4Abi, aevumSubscriptionsAbi, erc20Abi } from "./abi";
import {
  AEVUM_PAY_ADDRESS,
  AEVUM_PAY_EIP712_DOMAIN,
  AEVUM_PAY_V3_ADDRESS,
  AEVUM_PAY_V3_EIP712_DOMAIN,
  AEVUM_PAY_V4_ADDRESS,
  AEVUM_PAY_V4_EIP712_DOMAIN,
  AEVUM_RPC_URL,
  AEVUM_SUBSCRIPTIONS_ADDRESS,
  TUSD8_ADDRESS,
  TUSD8_DECIMALS,
  aevumTestnet,
  tusd8Domain,
} from "./chain";
import type {
  Agent,
  ApprovalRequest,
  CreateInvoiceResult,
  Invoice,
  InvoiceStatusCode,
  NetConsent,
  NetPreview,
  PaymentAuthorization,
  SignedNetConsent,
  Subscription,
  SubscriptionPlan,
  TxResult,
} from "./types";
import { INVOICE_STATUS_LABELS } from "./types";

/** Parse a human tUSD8 amount ("0.002") into base units (6 decimals). */
export function tusd8(amount: string): bigint {
  return parseUnits(amount, TUSD8_DECIMALS);
}

/** Format tUSD8 base units as a human amount. */
export function formatTusd8(amount: bigint): string {
  return formatUnits(amount, TUSD8_DECIMALS);
}

/** Human label for an invoice status code. */
export function invoiceStatusLabel(code: InvoiceStatusCode): string {
  return INVOICE_STATUS_LABELS[code] ?? `Unknown(${code})`;
}

/** Unix-seconds expiry `seconds` from now (agent registrations, consents). */
export function expiryIn(seconds: number): bigint {
  return BigInt(Math.floor(Date.now() / 1000) + seconds);
}

/**
 * Gas-limit floors per function. Aevum's eth_estimateGas badly underestimates
 * netting/batch calls (a 3-invoice settleNet estimates ~53k but needs >159k),
 * so the client floors the limit. Only gasUsed is charged — a generous limit
 * costs nothing extra.
 */
export const DEFAULT_GAS_FLOORS: Record<string, bigint> = {
  settleNet: 12_000_000n,
  settleNetAsAgent: 12_000_000n,
  payBatch: 1_500_000n,
  payBatchAsAgent: 1_500_000n,
  createInvoicesBatch: 12_000_000n,
};
export const DEFAULT_GAS_FLOOR = 600_000n;
/** Legacy gas price that works on Aevum testnet (base fee is ~7 wei). */
export const DEFAULT_GAS_PRICE = 2_000_000n;

export interface AevumPayClientOptions {
  /** Signer account (e.g. from `privateKeyToAccount`). Required for writes/signing. */
  account?: Account;
  /** Pre-built viem wallet client. Takes precedence over `account` for sending. */
  walletClient?: WalletClient<Transport, Chain, Account>;
  /** Pre-built viem public client. Defaults to one over `rpcUrl`. */
  publicClient?: PublicClient;
  /** RPC endpoint. Default https://rpc-test.qday.info. */
  rpcUrl?: string;
  /** Chain definition. Default `aevumTestnet` (44005). */
  chain?: Chain;
  /** AevumPay contract address. Default the V4 testnet deployment. */
  address?: Address;
  /**
   * Contract version targeted. Default: 4 when `address` is the V4 testnet
   * deployment, 3 for V3, else 2. V3 adds batch invoice creation, 128-invoice
   * netting sets, sub-agent delegation and guardian kill-switch; V4 adds the
   * approval queue, CoP skeletons, subscriptions and ERC-8004 binding.
   */
  version?: 2 | 3 | 4;
  /** AevumSubscriptions address (V4). Default the testnet deployment. */
  subscriptionsAddress?: Address;
  /** Token address. Default tUSD8 on Aevum testnet. */
  tokenAddress?: Address;
  /** Legacy gas price in wei. Default 2,000,000 (works on Aevum testnet). */
  gasPrice?: bigint;
  /** Multiplier applied to eth_estimateGas before flooring. Default 2. */
  gasMultiplier?: bigint;
  /** Per-function gas-limit floors. Merged over `DEFAULT_GAS_FLOORS`. */
  gasFloors?: Record<string, bigint>;
}

interface WriteCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

/**
 * Typed client for AevumPay (V4 by default; V2/V3 selectable) on QDay Aevum testnet.
 *
 * Safety model, applied to every write:
 *  1. `eth_call` simulation first — a reverting call throws the decoded
 *     contract error and is never broadcast (fail closed).
 *  2. Legacy transaction with a floored gas limit (see `DEFAULT_GAS_FLOORS`).
 *  3. Waits for the receipt and throws if it reverted on-chain.
 *
 * The contract is non-custodial: payments move payer → payee directly and the
 * contract's token balance is 0 after every call. Approvals the client sends
 * are always for the exact amount needed, never unlimited.
 */
export class AevumPayClient {
  readonly chain: Chain;
  readonly address: Address;
  readonly version: 2 | 3 | 4;
  readonly subscriptionsAddress: Address;
  readonly tokenAddress: Address;
  readonly publicClient: PublicClient;
  readonly account?: Account;
  private readonly walletClient?: WalletClient<Transport, Chain, Account>;
  private readonly rpcUrl: string;
  private readonly gasPrice: bigint;
  private readonly gasMultiplier: bigint;
  private readonly gasFloors: Record<string, bigint>;

  constructor(options: AevumPayClientOptions = {}) {
    this.chain = options.chain ?? aevumTestnet;
    this.rpcUrl = options.rpcUrl ?? this.chain.rpcUrls.default.http[0] ?? AEVUM_RPC_URL;
    this.address = options.address ?? AEVUM_PAY_ADDRESS;
    this.version =
      options.version ??
      (this.address.toLowerCase() === AEVUM_PAY_V4_ADDRESS.toLowerCase()
        ? 4
        : this.address.toLowerCase() === AEVUM_PAY_V3_ADDRESS.toLowerCase()
          ? 3
          : 2);
    this.subscriptionsAddress = options.subscriptionsAddress ?? AEVUM_SUBSCRIPTIONS_ADDRESS;
    this.tokenAddress = options.tokenAddress ?? TUSD8_ADDRESS;
    this.publicClient =
      options.publicClient ??
      createPublicClient({ chain: this.chain, transport: http(this.rpcUrl) });
    this.walletClient = options.walletClient;
    this.account = options.account ?? options.walletClient?.account;
    this.gasPrice = options.gasPrice ?? DEFAULT_GAS_PRICE;
    this.gasMultiplier = options.gasMultiplier ?? 2n;
    this.gasFloors = { ...DEFAULT_GAS_FLOORS, ...options.gasFloors };
  }

  /** A client sharing this one's chain/config but signing as `account`. */
  withAccount(account: Account): AevumPayClient {
    return new AevumPayClient({
      account,
      publicClient: this.publicClient,
      rpcUrl: this.rpcUrl,
      chain: this.chain,
      address: this.address,
      version: this.version,
      subscriptionsAddress: this.subscriptionsAddress,
      tokenAddress: this.tokenAddress,
      gasPrice: this.gasPrice,
      gasMultiplier: this.gasMultiplier,
      gasFloors: this.gasFloors,
    });
  }

  /** The ABI matching this client's contract version. */
  private get abi(): Abi {
    return (this.version === 4 ? aevumPayV4Abi : this.version === 3 ? aevumPayV3Abi : aevumPayAbi) as Abi;
  }

  private requireV3(method: string): void {
    if (this.version < 3) {
      throw new Error(
        `AevumPayClient.${method} requires AevumPayV3+ — construct the client with { address: AEVUM_PAY_V3_ADDRESS } (or V4) or { version: 3 }`,
      );
    }
  }

  private requireV4(method: string): void {
    if (this.version !== 4) {
      throw new Error(
        `AevumPayClient.${method} requires AevumPayV4 — construct the client with { address: AEVUM_PAY_V4_ADDRESS } or { version: 4 }`,
      );
    }
  }

  private requireAccount(): Account {
    if (!this.account) {
      throw new Error("AevumPayClient: no account configured — pass `account` or `walletClient`");
    }
    return this.account;
  }

  private wallet(): WalletClient<Transport, Chain, Account> {
    if (this.walletClient) return this.walletClient;
    return createWalletClient({
      account: this.requireAccount(),
      chain: this.chain,
      transport: http(this.rpcUrl),
    });
  }

  /** Simulate, then broadcast a legacy tx, then verify the receipt. Fail-closed. */
  private async write(call: WriteCall): Promise<TxResult> {
    const account = this.requireAccount();
    // 1. Simulate — throws the decoded revert reason; nothing is broadcast.
    await this.publicClient.simulateContract({
      address: call.address,
      abi: call.abi,
      functionName: call.functionName,
      args: call.args,
      account: account.address,
    } as never);
    // 2. Estimate, apply multiplier + per-function floor.
    const estimate = await this.publicClient.estimateGas({
      address: call.address,
      abi: call.abi,
      functionName: call.functionName,
      args: call.args,
      account: account.address,
    } as never);
    const floor = this.gasFloors[call.functionName] ?? DEFAULT_GAS_FLOOR;
    const multiplied = estimate * this.gasMultiplier;
    const gas = multiplied > floor ? multiplied : floor;
    // 3. Broadcast (legacy) and verify.
    const hash = await this.wallet().writeContract({
      address: call.address,
      abi: call.abi,
      functionName: call.functionName,
      args: call.args,
      type: "legacy",
      gas,
      gasPrice: this.gasPrice,
    } as never);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`AevumPayClient: transaction reverted on-chain: ${hash}`);
    }
    return { hash, receipt, gasUsed: receipt.gasUsed, blockNumber: receipt.blockNumber };
  }

  private pay_(functionName: string, args: readonly unknown[]): Promise<TxResult> {
    return this.write({ address: this.address, abi: this.abi, functionName, args });
  }

  private token_(functionName: string, args: readonly unknown[]): Promise<TxResult> {
    return this.write({ address: this.tokenAddress, abi: erc20Abi, functionName, args });
  }

  private async read<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: this.abi,
      functionName,
      args,
    } as never)) as T;
  }

  private subs_(functionName: string, args: readonly unknown[]): Promise<TxResult> {
    return this.write({ address: this.subscriptionsAddress, abi: aevumSubscriptionsAbi as Abi, functionName, args });
  }

  private async readSubs<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return (await this.publicClient.readContract({
      address: this.subscriptionsAddress,
      abi: aevumSubscriptionsAbi,
      functionName,
      args,
    } as never)) as T;
  }

  // ------------------------------------------------------------------ views

  /** Full invoice record. A nonexistent id returns zeroed fields (creator = 0x0). */
  async invoiceOf(invoiceId: Hex): Promise<Invoice> {
    const inv = await this.read<{
      creator: Address;
      payer: Address;
      amount: bigint;
      dueAt: bigint;
      paidAt: bigint;
      status: number;
      memo: string;
      pqAttestationHash: Hex;
    }>("invoiceOf", [invoiceId]);
    return { ...inv, status: inv.status as InvoiceStatusCode };
  }

  /** Current status; open invoices past `dueAt` read as Expired (4). */
  async statusOf(invoiceId: Hex): Promise<InvoiceStatusCode> {
    return (await this.read<number>("statusOf", [invoiceId])) as InvoiceStatusCode;
  }

  async isPaid(invoiceId: Hex): Promise<boolean> {
    return this.read<boolean>("isPaid", [invoiceId]);
  }

  /** Full agent record. A nonexistent agent returns zeroed fields (owner = 0x0). */
  async agentOf(agentAddress: Address): Promise<Agent> {
    return this.read<Agent>("agentOf", [agentAddress]);
  }

  async spentOf(agentAddress: Address): Promise<bigint> {
    return this.read<bigint>("spentOf", [agentAddress]);
  }

  async remainingSpend(agentAddress: Address): Promise<bigint> {
    return this.read<bigint>("remainingSpend", [agentAddress]);
  }

  async isAgentActive(agentAddress: Address): Promise<boolean> {
    return this.read<boolean>("isAgentActive", [agentAddress]);
  }

  async isPayeeAllowed(agent: Address, merchant: Address): Promise<boolean> {
    return this.read<boolean>("isPayeeAllowed", [agent, merchant]);
  }

  /** Merchant (confirmation-of-payee) name for an address; "" when none. */
  async nameOf(merchant: Address): Promise<string> {
    return this.read<string>("nameOf", [merchant]);
  }

  /** Address that owns a merchant name; 0x0 when unregistered. */
  async merchantOfName(name: string): Promise<Address> {
    return this.read<Address>("merchantOfName", [name]);
  }

  /** The EIP-3009 nonce a payer must sign to pay `invoiceId` through this contract. */
  async authorizationNonce(invoiceId: Hex): Promise<Hex> {
    return this.read<Hex>("authorizationNonce", [invoiceId]);
  }

  /** Commitment binding an ordered netting set — what consents sign. */
  async netSetHash(invoiceIds: Hex[], payers: Address[]): Promise<Hex> {
    return this.read<Hex>("netSetHash", [invoiceIds, payers]);
  }

  /** tUSD8 balance of an address, in base units. */
  async tokenBalance(owner: Address): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.tokenAddress,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    })) as bigint;
  }

  /** tUSD8 allowance `owner` has granted this contract, in base units. */
  async tokenAllowance(owner: Address): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.tokenAddress,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, this.address],
    })) as bigint;
  }

  /** Token balance held by the contract itself — 0 after every call (non-custodial). */
  async custodyBalance(): Promise<bigint> {
    return this.tokenBalance(this.address);
  }

  /**
   * Preview a netting set with the same validation settlement runs.
   * `payers[i]` is the designated payer of `invoiceIds[i]`.
   */
  async previewNet(invoiceIds: Hex[], payers: Address[]): Promise<NetPreview> {
    const [[parties, nets, gross, netMoved], setHash] = await Promise.all([
      this.read<[Address[], bigint[], bigint, bigint]>("previewNet", [invoiceIds, payers]),
      this.netSetHash(invoiceIds, payers),
    ]);
    const debtors: NetPreview["debtors"] = [];
    const creditors: NetPreview["creditors"] = [];
    parties.forEach((address, i) => {
      const net = nets[i]!;
      if (net < 0n) debtors.push({ address, debit: -net });
      else if (net > 0n) creditors.push({ address, credit: net });
    });
    return { parties, nets, gross, netMoved, setHash, debtors, creditors };
  }

  // ------------------------------------------------------- token allowances

  /** Approve this contract to pull exactly `amount` from the client account. */
  async approveToken(amount: bigint): Promise<TxResult> {
    return this.token_("approve", [this.address, amount]);
  }

  /**
   * Approve exactly `amount` if the current allowance is below it.
   * Returns the approval result, or null when no approval was needed.
   * Never approves more than `amount`.
   */
  async ensureAllowance(amount: bigint): Promise<TxResult | null> {
    const account = this.requireAccount();
    const current = await this.tokenAllowance(account.address);
    if (current >= amount) return null;
    return this.approveToken(amount);
  }

  // ---------------------------------------------------------------- invoices

  /**
   * Create an invoice for `amount` tUSD8 base units (see `tusd8("0.002")`).
   * `dueAt` is unix seconds; 0 = no expiry. The invoice id is parsed from the
   * `InvoiceCreated` event.
   */
  async createInvoice(params: {
    amount: bigint;
    memo?: string;
    dueAt?: bigint;
  }): Promise<CreateInvoiceResult> {
    const result = await this.pay_("createInvoice", [
      params.amount,
      params.memo ?? "",
      params.dueAt ?? 0n,
    ]);
    const [log] = parseEventLogs({ abi: this.abi, logs: result.receipt.logs, eventName: "InvoiceCreated" }) as unknown as { args: { invoiceId: Hex } }[];
    if (!log) throw new Error(`AevumPayClient: InvoiceCreated event missing in ${result.hash}`);
    return { ...result, invoiceId: log.args.invoiceId };
  }

  /**
   * V3: create up to 128 invoices in one transaction. Returns the invoice ids
   * parsed from the `InvoiceCreated` events, in input order.
   */
  async createInvoicesBatch(params: {
    amounts: bigint[];
    memos?: string[];
    dueAt?: bigint;
  }): Promise<TxResult & { invoiceIds: Hex[] }> {
    this.requireV3("createInvoicesBatch");
    const memos = params.memos ?? params.amounts.map(() => "");
    const result = await this.pay_("createInvoicesBatch", [params.amounts, memos, params.dueAt ?? 0n]);
    const logs = parseEventLogs({ abi: this.abi, logs: result.receipt.logs, eventName: "InvoiceCreated" }) as unknown as { args: { invoiceId: Hex } }[];
    if (logs.length !== params.amounts.length) {
      throw new Error(`AevumPayClient: expected ${params.amounts.length} InvoiceCreated events, got ${logs.length} in ${result.hash}`);
    }
    return { ...result, invoiceIds: logs.map((l) => l.args.invoiceId) };
  }

  /** Cancel an open invoice. Creator only. */
  async cancelInvoice(invoiceId: Hex): Promise<TxResult> {
    return this.pay_("cancelInvoice", [invoiceId]);
  }

  /**
   * Refund a paid invoice (creator → original payer). Creator only; the
   * creator must hold the funds and approve the exact amount first — the
   * contract never escrows, so there is nothing to release.
   */
  async refund(invoiceId: Hex): Promise<TxResult> {
    const invoice = await this.invoiceOf(invoiceId);
    await this.ensureAllowance(invoice.amount);
    return this.pay_("refund", [invoiceId]);
  }

  /**
   * Pay an invoice from the client account. Reads the exact amount on-chain
   * and approves exactly that amount first if the allowance is short
   * (`approval` in the result is null when no approval tx was needed).
   */
  async pay(invoiceId: Hex): Promise<TxResult & { approval: TxResult | null }> {
    const invoice = await this.invoiceOf(invoiceId);
    const approval = await this.ensureAllowance(invoice.amount);
    const result = await this.pay_("pay", [invoiceId, invoice.amount]);
    return { ...result, approval };
  }

  /**
   * Pay many invoices atomically from the client account. Approves exactly
   * the batch total first if the allowance is short.
   */
  async payBatch(invoiceIds: Hex[]): Promise<TxResult & { approval: TxResult | null }> {
    let total = 0n;
    for (const id of invoiceIds) total += (await this.invoiceOf(id)).amount;
    const approval = await this.ensureAllowance(total);
    const result = await this.pay_("payBatch", [invoiceIds]);
    return { ...result, approval };
  }

  // ------------------------------------------------------ EIP-3009 (gasless)

  /**
   * Sign an EIP-3009 `ReceiveWithAuthorization` paying `invoiceId`.
   * The signature is bound to this one invoice (nonce =
   * `authorizationNonce(invoiceId)`), so a relayer cannot reuse it elsewhere.
   * The signer needs no gas and no prior approval.
   */
  async signPaymentAuthorization(params: {
    invoiceId: Hex;
    /** Signer; defaults to the client account. */
    account?: Account;
    /** Validity window in seconds from now. Default 600. */
    validForSeconds?: number;
  }): Promise<PaymentAuthorization> {
    const account = params.account ?? this.requireAccount();
    const [invoice, nonce] = await Promise.all([
      this.invoiceOf(params.invoiceId),
      this.authorizationNonce(params.invoiceId),
    ]);
    const message = {
      from: account.address,
      to: this.address,
      value: invoice.amount,
      validAfter: 0n,
      validBefore: expiryIn(params.validForSeconds ?? 600),
      nonce,
    };
    const signature = await this.signTypedData(account, {
      domain: tusd8Domain(this.chain.id, this.tokenAddress),
      types: RECEIVE_WITH_AUTHORIZATION_TYPES,
      primaryType: "ReceiveWithAuthorization",
      message,
    });
    const { v, r, s } = parseSignature(signature);
    return { ...message, v: Number(v), r, s };
  }

  /**
   * Submit a signed EIP-3009 payment. Anyone can relay it (the client account
   * pays gas); funds move `from` → contract → creator inside one call, and
   * the contract ends with a zero balance.
   */
  async payWithAuthorization(invoiceId: Hex, auth: PaymentAuthorization): Promise<TxResult> {
    return this.pay_("payWithAuthorization", [
      invoiceId,
      auth.from,
      auth.validAfter,
      auth.validBefore,
      auth.v,
      auth.r,
      auth.s,
    ]);
  }

  // ------------------------------------------------------------------ agents

  /**
   * Register an agent under the client account (the owner). The agent gets a
   * hard on-chain spend cap: every agent-funded payment is checked against
   * `spendLimit` (gross, never net) before any token moves. Names are unique
   * among active agents.
   */
  async registerAgent(params: {
    name: string;
    agent: Address;
    spendLimit: bigint;
    /** Unix seconds; see `expiryIn`. */
    expiry: bigint;
  }): Promise<TxResult> {
    return this.pay_("registerAgent", [params.name, params.agent, params.spendLimit, params.expiry]);
  }

  /**
   * Revoke an agent. On V2: owner only. On V3 also callable by the agent's
   * guardian (kill-switch) or its parent agent. Takes effect immediately
   * for all later payments, including every sub-agent below it (V3).
   */
  async revokeAgent(agent: Address): Promise<TxResult> {
    return this.pay_("revokeAgent", [agent]);
  }

  /**
   * V3: delegate a scoped sub-budget to a sub-agent. Callable by the parent
   * agent's owner or by the parent agent itself. The sub's payments debit
   * the gross `spent` of the sub AND every ancestor, so the parent's
   * remaining budget is enforced dynamically; the sub's limit must fit the
   * parent's remaining chain budget and its expiry must not exceed the
   * parent's (depth capped at 4).
   */
  async registerSubAgent(params: {
    parentAgent: Address;
    name: string;
    sub: Address;
    spendLimit: bigint;
    /** Unix seconds; see `expiryIn`. Must be ≤ the parent's expiry. */
    expiry: bigint;
  }): Promise<TxResult> {
    this.requireV3("registerSubAgent");
    return this.pay_("registerSubAgent", [
      params.parentAgent,
      params.name,
      params.sub,
      params.spendLimit,
      params.expiry,
    ]);
  }

  /**
   * V3: appoint (or clear with the zero address) an agent's kill-switch
   * guardian. Owner only. A guardian may revoke the agent instantly but
   * can never spend, raise limits, or change allowlists.
   */
  async setAgentGuardian(agent: Address, guardian: Address): Promise<TxResult> {
    this.requireV3("setAgentGuardian");
    return this.pay_("setAgentGuardian", [agent, guardian]);
  }

  /** V3: the delegating parent of an agent (zero address = top-level). */
  async parentOf(agent: Address): Promise<Address> {
    this.requireV3("parentOf");
    return this.read<Address>("parentOf", [agent]);
  }

  /** V3: the kill-switch guardian of an agent (zero address = none). */
  async guardianOf(agent: Address): Promise<Address> {
    this.requireV3("guardianOf");
    return this.read<Address>("guardianOf", [agent]);
  }

  /** V3: delegation depth of an agent (0 = top-level). */
  async depthOf(agent: Address): Promise<number> {
    this.requireV3("depthOf");
    return Number(await this.read<bigint>("depthOf", [agent]));
  }

  /**
   * V3: effective remaining budget across the whole delegation chain — the
   * minimum of (spendLimit − spent) over the agent and every ancestor.
   */
  async chainRemaining(agent: Address): Promise<bigint> {
    this.requireV3("chainRemaining");
    return this.read<bigint>("chainRemaining", [agent]);
  }

  /** Allow or disallow `merchant` as a payee for `agent`. Owner only. */
  async setAgentPayee(agent: Address, merchant: Address, allowed: boolean): Promise<TxResult> {
    return this.pay_("setAgentPayee", [agent, merchant, allowed]);
  }

  /** Switch `agent` into allowlist-only mode (or back). Owner only. */
  async setAgentAllowlistOnly(agent: Address, allowlistOnly: boolean): Promise<TxResult> {
    return this.pay_("setAgentAllowlistOnly", [agent, allowlistOnly]);
  }

  /**
   * Pay an invoice as a registered agent. The client account must BE the
   * agent (the agent key signs; funds pull from the owner, bounded by the
   * on-chain cap). The owner must have approved the contract for the amount.
   */
  async payAsAgent(invoiceId: Hex, agentAddress?: Address): Promise<TxResult> {
    const agent = agentAddress ?? this.requireAccount().address;
    return this.pay_("payAsAgent", [invoiceId, agent]);
  }

  /**
   * Gasless agent payment: the owner signs EIP-3009 off-chain (see
   * `signPaymentAuthorization` with the owner as signer) and anyone submits.
   * Same revoke/expiry/allowlist/limit checks as `payAsAgent`.
   */
  async payAsAgentWithAuthorization(
    invoiceId: Hex,
    agentAddress: Address,
    auth: PaymentAuthorization,
  ): Promise<TxResult> {
    return this.pay_("payAsAgentWithAuthorization", [
      invoiceId,
      agentAddress,
      auth.from,
      auth.validAfter,
      auth.validBefore,
      auth.v,
      auth.r,
      auth.s,
    ]);
  }

  /** Pay many invoices as a registered agent, atomically. Client account must be the agent. */
  async payBatchAsAgent(invoiceIds: Hex[], agentAddress?: Address): Promise<TxResult> {
    const agent = agentAddress ?? this.requireAccount().address;
    return this.pay_("payBatchAsAgent", [invoiceIds, agent]);
  }

  // ----------------------------------------------------------------- netting

  /**
   * Sign a netting consent: an EIP-712 capped debit binding the exact set
   * (`setHash`), the maximum net debit accepted, and an expiry. The contract
   * rejects settlement if the signer's actual debit exceeds `maxDebit`, the
   * consent expired, or the set hash differs.
   */
  async signNetConsent(params: {
    setHash: Hex;
    maxDebit: bigint;
    /** Signer (a net debtor); defaults to the client account. */
    account?: Account;
    /** Unix seconds; default one hour from now. */
    expiry?: bigint;
  }): Promise<SignedNetConsent> {
    const account = params.account ?? this.requireAccount();
    const consent: NetConsent = {
      setHash: params.setHash,
      maxDebit: params.maxDebit,
      expiry: params.expiry ?? expiryIn(3600),
    };
    const signature = await this.signTypedData(account, {
      domain: {
        ...(this.version === 4 ? AEVUM_PAY_V4_EIP712_DOMAIN : this.version === 3 ? AEVUM_PAY_V3_EIP712_DOMAIN : AEVUM_PAY_EIP712_DOMAIN),
        chainId: this.chain.id,
        verifyingContract: this.address,
      },
      types: NET_CONSENT_TYPES,
      primaryType: "NetConsent",
      message: consent,
    });
    return { debtor: account.address, consent, signature };
  }

  /**
   * Collect one consent per net debtor, in parties order (the order
   * `settleNet` consumes them). `signers` maps debtor address → account.
   * `maxDebit` defaults to each debtor's exact previewed debit.
   * `skipDebtors` omits addresses that need no consent (the agent owner in
   * `settleNetAsAgent`).
   */
  async collectNetConsents(
    preview: NetPreview,
    signers: ReadonlyMap<Address, Account> | Record<string, Account>,
    options: { expiry?: bigint; skipDebtors?: Address[] } = {},
  ): Promise<SignedNetConsent[]> {
    const get = (addr: Address): Account | undefined =>
      signers instanceof Map
        ? signers.get(addr)
        : (signers as Record<string, Account>)[addr] ??
          Object.entries(signers as Record<string, Account>).find(
            ([k]) => k.toLowerCase() === addr.toLowerCase(),
          )?.[1];
    const skip = new Set((options.skipDebtors ?? []).map((a) => a.toLowerCase()));
    const out: SignedNetConsent[] = [];
    for (const { address, debit } of preview.debtors) {
      if (skip.has(address.toLowerCase())) continue;
      const signer = get(address);
      if (!signer) throw new Error(`AevumPayClient: no signer provided for net debtor ${address}`);
      out.push(
        await this.signNetConsent({
          account: signer,
          setHash: preview.setHash,
          maxDebit: debit,
          expiry: options.expiry,
        }),
      );
    }
    return out;
  }

  /**
   * Settle a netting set: only net amounts move, directly debtor → creditor;
   * the contract never holds funds. Atomic — any failed check reverts all.
   * Debtors must have approved the contract for at least their net debit.
   * `consents` must be one per net debtor, in parties order (see
   * `collectNetConsents`).
   */
  async settleNet(params: {
    invoiceIds: Hex[];
    payers: Address[];
    consents: SignedNetConsent[];
  }): Promise<TxResult> {
    return this.pay_("settleNet", [
      params.invoiceIds,
      params.payers,
      params.consents.map((c) => c.consent),
      params.consents.map((c) => c.signature),
    ]);
  }

  /**
   * Agent-funded netting. Entries whose payer is the agent's owner consume
   * GROSS spend-limit budget and obey the payee allowlist; the owner's net
   * debit needs no consent signature (the agent rails are the consent).
   * Client account must be the agent.
   */
  async settleNetAsAgent(params: {
    invoiceIds: Hex[];
    payers: Address[];
    agentAddress?: Address;
    consents: SignedNetConsent[];
  }): Promise<TxResult> {
    const agent = params.agentAddress ?? this.requireAccount().address;
    return this.pay_("settleNetAsAgent", [
      params.invoiceIds,
      params.payers,
      agent,
      params.consents.map((c) => c.consent),
      params.consents.map((c) => c.signature),
    ]);
  }

  /**
   * Convenience: preview → sign every debtor's consent → approve each exact
   * debit → settle, in one call. `signers` maps every net debtor to its
   * account (used both for consent signatures and approvals).
   */
  async settleNetWithSigners(params: {
    invoiceIds: Hex[];
    payers: Address[];
    signers: ReadonlyMap<Address, Account> | Record<string, Account>;
    consentExpiry?: bigint;
  }): Promise<TxResult & { preview: NetPreview; approvals: TxResult[] }> {
    const preview = await this.previewNet(params.invoiceIds, params.payers);
    const consents = await this.collectNetConsents(preview, params.signers, {
      expiry: params.consentExpiry,
    });
    const approvals: TxResult[] = [];
    for (const c of consents) {
      const signer = lookupSigner(params.signers, c.debtor);
      if (!signer) throw new Error(`AevumPayClient: no signer provided for net debtor ${c.debtor}`);
      const approval = await this.withAccount(signer).ensureAllowance(
        preview.debtors.find((d) => d.address === c.debtor)!.debit,
      );
      if (approval) approvals.push(approval);
    }
    const result = await this.settleNet({
      invoiceIds: params.invoiceIds,
      payers: params.payers,
      consents,
    });
    return { ...result, preview, approvals };
  }

  /** Like `settleNetWithSigners`, but agent-funded (owner debit needs no consent). */
  async settleNetAsAgentWithSigners(params: {
    invoiceIds: Hex[];
    payers: Address[];
    agentAddress?: Address;
    signers: ReadonlyMap<Address, Account> | Record<string, Account>;
    consentExpiry?: bigint;
  }): Promise<TxResult & { preview: NetPreview; approvals: TxResult[] }> {
    const agent = params.agentAddress ?? this.requireAccount().address;
    const agentRecord = await this.agentOf(agent);
    const preview = await this.previewNet(params.invoiceIds, params.payers);
    const consents = await this.collectNetConsents(preview, params.signers, {
      expiry: params.consentExpiry,
      skipDebtors: [agentRecord.owner],
    });
    const approvals: TxResult[] = [];
    for (const c of consents) {
      const signer = lookupSigner(params.signers, c.debtor);
      if (!signer) throw new Error(`AevumPayClient: no signer provided for net debtor ${c.debtor}`);
      const approval = await this.withAccount(signer).ensureAllowance(
        preview.debtors.find((d) => d.address === c.debtor)!.debit,
      );
      if (approval) approvals.push(approval);
    }
    // The owner funds its own net debit through the agent rails; approve exactly it.
    const ownerDebit = preview.debtors.find(
      (d) => d.address.toLowerCase() === agentRecord.owner.toLowerCase(),
    )?.debit;
    if (ownerDebit) {
      const ownerSigner = lookupSigner(params.signers, agentRecord.owner);
      if (ownerSigner) {
        const approval = await this.withAccount(ownerSigner).ensureAllowance(ownerDebit);
        if (approval) approvals.push(approval);
      }
    }
    const result = await this.settleNetAsAgent({
      invoiceIds: params.invoiceIds,
      payers: params.payers,
      agentAddress: agent,
      consents,
    });
    return { ...result, preview, approvals };
  }

  // ------------------------------------------------------- names & attestation

  /** Register (or change) your merchant name: 1–32 bytes, unique. Confirmation of payee. */
  async registerName(name: string): Promise<TxResult> {
    return this.pay_("registerName", [name]);
  }

  /** Anchor a post-quantum attestation hash to an invoice, exactly once. Creator only. */
  async anchorAttestation(invoiceId: Hex, hash: Hex): Promise<TxResult> {
    return this.pay_("anchorAttestation", [invoiceId, hash]);
  }

  // ------------------------------------------------- V4: approval queue

  /** Set an agent's per-payment auto-approve limit (0 disables the queue). Root owner only. */
  async setAgentAutoApproveLimit(agent: Address, limit: bigint): Promise<TxResult> {
    this.requireV4("setAgentAutoApproveLimit");
    return this.pay_("setAgentAutoApproveLimit", [agent, limit]);
  }

  /**
   * Queue an over-threshold agent payment for human approval. Call as the
   * agent key when `payAsAgent` reverts `ApprovalRequired`. Returns the
   * request id (from simulation; the tx is verified before returning).
   */
  async requestAgentPayment(invoiceId: Hex, agentAddress?: Address): Promise<TxResult & { requestId: bigint }> {
    this.requireV4("requestAgentPayment");
    const agent = agentAddress ?? this.requireAccount().address;
    const { result } = await this.publicClient.simulateContract({
      address: this.address, abi: this.abi, functionName: "requestAgentPayment",
      args: [invoiceId, agent], account: this.requireAccount().address,
    } as never);
    const tx = await this.pay_("requestAgentPayment", [invoiceId, agent]);
    return { ...tx, requestId: result as bigint };
  }

  /** Approve a queued payment (root owner only). Re-runs every rail, then pays. */
  async approveAgentPayment(requestId: bigint): Promise<TxResult> {
    this.requireV4("approveAgentPayment");
    return this.pay_("approveAgentPayment", [requestId]);
  }

  /** Reject a queued payment (root owner only). The invoice stays open. */
  async rejectAgentPayment(requestId: bigint): Promise<TxResult> {
    this.requireV4("rejectAgentPayment");
    return this.pay_("rejectAgentPayment", [requestId]);
  }

  /** Cancel your own pending request (agent key only). */
  async cancelAgentPaymentRequest(requestId: bigint): Promise<TxResult> {
    this.requireV4("cancelAgentPaymentRequest");
    return this.pay_("cancelAgentPaymentRequest", [requestId]);
  }

  /** Read a queued payment request. A nonexistent id returns zeroed fields. */
  async approvalRequestOf(requestId: bigint): Promise<ApprovalRequest> {
    this.requireV4("approvalRequestOf");
    return this.read<ApprovalRequest>("approvalRequestOf", [requestId]);
  }

  // ------------------------------------------------- V4: CoP names + identity

  /** Resolve any spelling of a merchant name through its confusable skeleton (zero address = unregistered). */
  async merchantOfSkeleton(name: string): Promise<Address> {
    this.requireV4("merchantOfSkeleton");
    return this.read<Address>("merchantOfSkeleton", [name]);
  }

  /** A merchant's timelocked name change in flight (`newName` empty = none). */
  async pendingNameChangeOf(merchant: Address): Promise<{ newName: string; executeAfter: bigint }> {
    this.requireV4("pendingNameChangeOf");
    const [newName, executeAfter] = await this.read<[string, bigint]>("pendingNameChangeOf", [merchant]);
    return { newName, executeAfter };
  }

  /** Execute your pending name change once its 24h timelock has passed. */
  async executeNameChange(): Promise<TxResult> {
    this.requireV4("executeNameChange");
    return this.pay_("executeNameChange", []);
  }

  /** Bind an agent key to an ERC-8004 IdentityRegistry entry. Root owner only. */
  async setAgentIdentity(agent: Address, registry: Address, identityId: bigint): Promise<TxResult> {
    this.requireV4("setAgentIdentity");
    return this.pay_("setAgentIdentity", [agent, registry, identityId]);
  }

  /** An agent's ERC-8004 binding (zero registry = unbound). */
  async agentIdentityOf(agent: Address): Promise<{ registry: Address; identityId: bigint }> {
    this.requireV4("agentIdentityOf");
    const [registry, identityId] = await this.read<[Address, bigint]>("agentIdentityOf", [agent]);
    return { registry, identityId };
  }

  // ------------------------------------------------- V4: subscriptions

  /** Create a recurring plan (you are the merchant). Interval ≥ 60s. Returns the plan id. */
  async createPlan(params: { amount: bigint; intervalSeconds: bigint; memo: string }): Promise<TxResult & { planId: bigint }> {
    this.requireV4("createPlan");
    const { result } = await this.publicClient.simulateContract({
      address: this.subscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "createPlan",
      args: [params.amount, params.intervalSeconds, params.memo], account: this.requireAccount().address,
    } as never);
    const tx = await this.subs_("createPlan", [params.amount, params.intervalSeconds, params.memo]);
    return { ...tx, planId: result as bigint };
  }

  /** Deactivate your plan: no new subscriptions or collections. */
  async deactivatePlan(planId: bigint): Promise<TxResult> {
    this.requireV4("deactivatePlan");
    return this.subs_("deactivatePlan", [planId]);
  }

  /** Subscribe (human-funded; approve AevumPayV4 for the token first). `maxPeriods` 0 = until cancelled. */
  async subscribe(planId: bigint, maxPeriods = 0): Promise<TxResult & { subId: bigint }> {
    this.requireV4("subscribe");
    const { result } = await this.publicClient.simulateContract({
      address: this.subscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "subscribe",
      args: [planId, maxPeriods], account: this.requireAccount().address,
    } as never);
    const tx = await this.subs_("subscribe", [planId, maxPeriods]);
    return { ...tx, subId: result as bigint };
  }

  /** Subscribe funded by an agent (call as the agent key; collects debit the agent chain gross). */
  async subscribeAsAgent(planId: bigint, agentAddress?: Address, maxPeriods = 0): Promise<TxResult & { subId: bigint }> {
    this.requireV4("subscribeAsAgent");
    const agent = agentAddress ?? this.requireAccount().address;
    const { result } = await this.publicClient.simulateContract({
      address: this.subscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "subscribeAsAgent",
      args: [planId, agent, maxPeriods], account: this.requireAccount().address,
    } as never);
    const tx = await this.subs_("subscribeAsAgent", [planId, agent, maxPeriods]);
    return { ...tx, subId: result as bigint };
  }

  /** Collect the current period (permissionless): creates + pays that period's invoice atomically. */
  async collectSubscription(subId: bigint): Promise<TxResult & { invoiceId: Hex }> {
    this.requireV4("collectSubscription");
    const { result } = await this.publicClient.simulateContract({
      address: this.subscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "collectSubscription",
      args: [subId], account: this.requireAccount().address,
    } as never);
    const tx = await this.subs_("collectSubscription", [subId]);
    return { ...tx, invoiceId: result as Hex };
  }

  /** Cancel a subscription (subscriber, or the agent's root owner for agent-funded subs). */
  async cancelSubscription(subId: bigint): Promise<TxResult> {
    this.requireV4("cancelSubscription");
    return this.subs_("cancelSubscription", [subId]);
  }

  /** Read a plan. */
  async planOf(planId: bigint): Promise<SubscriptionPlan> {
    this.requireV4("planOf");
    return this.readSubs<SubscriptionPlan>("planOf", [planId]);
  }

  /** Read a subscription. */
  async subscriptionOf(subId: bigint): Promise<Subscription> {
    this.requireV4("subscriptionOf");
    return this.readSubs<Subscription>("subscriptionOf", [subId]);
  }

  // ----------------------------------------------------------------- signing

  private async signTypedData(
    account: Account,
    typedData: {
      domain: object;
      types: Record<string, readonly { name: string; type: string }[]>;
      primaryType: string;
      message: object;
    },
  ): Promise<Hex> {
    // Local accounts sign directly; JSON-RPC accounts go through a wallet client.
    if ("signTypedData" in account && typeof account.signTypedData === "function") {
      return account.signTypedData(typedData as never);
    }
    const wallet =
      this.walletClient && this.walletClient.account?.address === account.address
        ? this.walletClient
        : createWalletClient({ account, chain: this.chain, transport: http(this.rpcUrl) });
    return wallet.signTypedData({ account, ...typedData } as never);
  }
}

function lookupSigner(
  signers: ReadonlyMap<Address, Account> | Record<string, Account>,
  address: Address,
): Account | undefined {
  if (signers instanceof Map) return signers.get(address);
  return (
    (signers as Record<string, Account>)[address] ??
    Object.entries(signers as Record<string, Account>).find(
      ([k]) => k.toLowerCase() === address.toLowerCase(),
    )?.[1]
  );
}

/** EIP-712 types for tUSD8 `ReceiveWithAuthorization` (EIP-3009). */
export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** EIP-712 types for AevumPay netting consents. */
export const NET_CONSENT_TYPES = {
  NetConsent: [
    { name: "setHash", type: "bytes32" },
    { name: "maxDebit", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const;

/** Create an `AevumPayClient`. See `AevumPayClientOptions`. */
export function createAevumPayClient(options: AevumPayClientOptions = {}): AevumPayClient {
  return new AevumPayClient(options);
}
