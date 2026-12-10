# @aevum-pay/sdk

TypeScript SDK for **AevumPay** — stablecoin (tUSD8) invoice payments for humans and AI agents on **QDay Aevum testnet** (chain 44005), built with [viem](https://viem.sh).

- **Invoices** — create, pay, cancel, refund; exact-amount payments, no partials.
- **Gasless payments** — EIP-3009 `ReceiveWithAuthorization` bound to one invoice; any relayer can submit, the payer needs no gas and no prior approval.
- **Capped AI agents** — register an agent key with an on-chain spend limit, expiry, instant revoke, and an optional payee allowlist. The agent never holds funds; payments pull from the owner and every check runs before any token moves.
- **Batch payments** — pay many invoices atomically (`payBatch`, `payBatchAsAgent`).
- **Non-custodial multilateral netting** — a set of invoices settles atomically while only net amounts move, directly debtor → creditor. A 6-invoice, 0.017 tUSD8 set in the example below moves 0.004. The contract's token balance is 0 after every call — it is a clearing *rule*, not a clearing *house*.
- **Confirmation of payee** — unique merchant names (`registerName` / `nameOf`) so a payer can verify who they are about to pay.
- **PQ attestation anchors** — anchor a post-quantum attestation hash (e.g. an ML-DSA digest) to an invoice, exactly once.

Every SDK write is **simulated first** (`eth_call`): a reverting call throws the decoded contract error and is never broadcast. Approvals the SDK sends are always for the exact amount needed, never unlimited.

## Install

```bash
npm install @aevum-pay/sdk viem
# or: pnpm add @aevum-pay/sdk viem
```

`viem` (^2.57.0) is a peer dependency. Node ≥ 18.

## Quickstart — merchant + buyer

```ts
import { createAevumPayClient, tusd8 } from "@aevum-pay/sdk";
import { privateKeyToAccount } from "viem/accounts";

const merchant = createAevumPayClient({ account: privateKeyToAccount(MERCHANT_KEY) });
const { invoiceId, hash } = await merchant.createInvoice({
  amount: tusd8("0.002"), // tUSD8 has 6 decimals; tusd8() parses human amounts
  memo: "order-1",
});

const buyer = merchant.withAccount(privateKeyToAccount(BUYER_KEY));
await buyer.pay(invoiceId); // approves the exact amount first if needed, then pays

await merchant.statusOf(invoiceId); // 1 = Paid (see InvoiceStatus)
```

Gasless variant — buyer signs off-chain, anyone relays:

```ts
const auth = await buyer.signPaymentAuthorization({ invoiceId }); // EIP-3009, bound to this invoice
await merchant.payWithAuthorization(invoiceId, auth); // merchant pays gas; funds move buyer → merchant
```

## Quickstart — AI agent with a hard spend cap

```ts
import { createAevumPayClient, expiryIn, tusd8 } from "@aevum-pay/sdk";
import { privateKeyToAccount } from "viem/accounts";

const owner = createAevumPayClient({ account: privateKeyToAccount(OWNER_KEY) });

// Register the agent: 0.005 tUSD8 cap, 1-day expiry, payee allowlist on.
await owner.registerAgent({
  name: "billing-agent",
  agent: agentAccount.address,
  spendLimit: tusd8("0.005"),
  expiry: expiryIn(86_400),
});
await owner.setAgentAllowlistOnly(agentAccount.address, true);
await owner.setAgentPayee(agentAccount.address, merchantAddress, true);
await owner.approveToken(tusd8("0.005")); // owner funds agent payments

// The agent key pays; the contract enforces cap + expiry + allowlist on-chain.
const agent = owner.withAccount(agentAccount);
await agent.payAsAgent(invoiceId);

await owner.spentOf(agentAccount.address); // gross spend so far
await owner.revokeAgent(agentAccount.address); // instant; later payments revert
```

## Quickstart — multilateral netting

```ts
// invoiceIds[i] is owed by payers[i]. Preview runs the same validation as settlement.
const preview = await client.previewNet(invoiceIds, payers);
preview.gross; // sum of all invoices
preview.netMoved; // what actually moves (sum of positive nets)
preview.debtors; // [{ address, debit }] — each signs one capped consent

// One call: sign every debtor's EIP-712 consent, approve exact debits, settle.
await client.settleNetWithSigners({
  invoiceIds,
  payers,
  signers: new Map([[debtorAddress, debtorAccount]]),
});
```

Prefer to drive it manually? `signNetConsent`, `collectNetConsents` and `settleNet` are exposed separately; `settleNetAsAgent` / `settleNetAsAgentWithSigners` fund the owner's entries through the agent rails (gross cap accounting, no consent signature needed for the owner).

## API reference

### `createAevumPayClient(options)` / `new AevumPayClient(options)`

| Option | Default | Meaning |
|---|---|---|
| `account` | — | viem `Account` used to sign writes. Required for writes. |
| `walletClient` | — | Pre-built viem wallet client (takes precedence for sending). |
| `publicClient` | built from `rpcUrl` | Pre-built viem public client. |
| `rpcUrl` | `https://rpc-test.qday.info` | RPC endpoint. |
| `chain` | `aevumTestnet` (44005) | Chain definition. |
| `address` | AevumPayV4 testnet deployment | AevumPay contract address. |
| `tokenAddress` | tUSD8 | Token address. |
| `gasPrice` | `2_000_000n` wei | Legacy gas price (works on Aevum testnet). |
| `gasMultiplier` | `2n` | Multiplier on `eth_estimateGas` before flooring. |
| `gasFloors` | `DEFAULT_GAS_FLOORS` | Per-function gas-limit floors (see below). |

`client.withAccount(account)` returns a client with the same config signing as another account — handy for multi-party flows.

### Writes (all simulate first, then broadcast a legacy tx and verify the receipt)

| Method | Description |
|---|---|
| `createInvoice({ amount, memo?, dueAt? })` | Create an invoice; returns `{ invoiceId, hash, receipt, … }`. `dueAt` unix seconds, 0 = no expiry. |
| `pay(invoiceId)` | Pay from the client account; approves the exact amount first if the allowance is short. Result includes `approval` (null if none needed). |
| `payBatch(invoiceIds)` | Pay many invoices atomically; approves the exact total first. |
| `signPaymentAuthorization({ invoiceId, account?, validForSeconds? })` | Sign an EIP-3009 authorization for one invoice. Signer needs no gas/approval. |
| `payWithAuthorization(invoiceId, auth)` | Relay a signed EIP-3009 payment (anyone can submit). |
| `cancelInvoice(invoiceId)` | Cancel an open invoice (creator only). |
| `refund(invoiceId)` | Refund a paid invoice creator → payer (creator only; approves exact amount). |
| `approveToken(amount)` / `ensureAllowance(amount)` | Exact-amount approval to the contract; `ensureAllowance` is a no-op when already covered. |
| `registerAgent({ name, agent, spendLimit, expiry })` | Register an agent under the client account (owner). Names unique among active agents. |
| `revokeAgent(agent)` | Revoke instantly (owner only). |
| `setAgentPayee(agent, merchant, allowed)` | Manage the payee allowlist (owner only). |
| `setAgentAllowlistOnly(agent, only)` | Toggle allowlist-only mode (owner only). |
| `payAsAgent(invoiceId, agentAddress?)` | Pay as the agent — client account must **be** the agent; funds pull from the owner within the cap. |
| `payAsAgentWithAuthorization(invoiceId, agent, auth)` | Gasless agent payment: owner signs EIP-3009, anyone relays. |
| `payBatchAsAgent(invoiceIds, agentAddress?)` | Atomic agent batch; cap checked on the gross sum. |
| `previewNet(invoiceIds, payers)` | Validate + compute parties, nets, gross, netMoved, setHash, debtors, creditors. |
| `signNetConsent({ setHash, maxDebit, account?, expiry? })` | Sign one debtor's EIP-712 capped consent. |
| `collectNetConsents(preview, signers, opts?)` | One consent per net debtor, in parties order. |
| `settleNet({ invoiceIds, payers, consents })` | Settle a netting set with pre-collected consents. |
| `settleNetWithSigners({ invoiceIds, payers, signers })` | Preview → consents → exact approvals → settle, in one call. |
| `settleNetAsAgent({ … })` / `settleNetAsAgentWithSigners({ … })` | Agent-funded netting (owner entries consume gross cap; owner needs no consent). |
| `registerName(name)` | Register/change your merchant name (confirmation of payee). |
| `anchorAttestation(invoiceId, hash)` | Anchor a PQ attestation hash, exactly once (creator only). |

### Views

| Method | Returns |
|---|---|
| `invoiceOf(invoiceId)` | `{ creator, payer, amount, dueAt, paidAt, status, memo, pqAttestationHash }` |
| `statusOf(invoiceId)` | `InvoiceStatus` code (0 Open, 1 Paid, 2 Refunded, 3 Cancelled, 4 Expired) |
| `isPaid(invoiceId)` | boolean |
| `agentOf(agent)` | `{ owner, agentAddress, name, spendLimit, spent, expiry, revoked, allowlistOnly }` |
| `spentOf` / `remainingSpend` / `isAgentActive` / `isPayeeAllowed` | Agent accounting + gates |
| `nameOf(merchant)` / `merchantOfName(name)` | Merchant-name lookups |
| `authorizationNonce(invoiceId)` | EIP-3009 nonce bound to an invoice |
| `netSetHash(invoiceIds, payers)` | Netting set commitment consents sign |
| `tokenBalance(owner)` / `tokenAllowance(owner)` | tUSD8 balance / allowance to the contract |
| `custodyBalance()` | Token balance held by the contract — always 0 (non-custodial proof) |

### Helpers & constants

`tusd8("0.002")` / `formatTusd8(x)` — amount parsing/formatting (6 decimals). `expiryIn(seconds)`, `invoiceStatusLabel(code)`, `aevumTestnet`, `AEVUM_PAY_V2_ADDRESS`, `TUSD8_ADDRESS`, `aevumPayV2Abi` (full ABI), `erc20Abi`, `eip3009Abi`, `getLogsChunked` (Aevum caps `eth_getLogs` at 1,000 blocks), `txUrl` / `addressUrl`, `NET_CONSENT_TYPES`, `RECEIVE_WITH_AUTHORIZATION_TYPES`.

## Security notes

- **Non-custodial by construction.** Payments move payer → payee directly (`transferFrom`); the contract never holds funds. `custodyBalance()` is 0 after every call. Refunds work the same way in reverse — the creator re-approves and funds flow back; nothing is ever escrowed to release.
- **Agent caps are enforced on-chain, gross, before any transfer.** Every agent-funded path (single, batch, netting) checks revoke + expiry + allowlist + `spent + gross ≤ spendLimit` first, and `spent` increases by the gross amount — netting cycles cannot launder spend-limit usage. A compromised agent key can spend at most the remaining cap, only to allowlisted payees (in allowlist mode), only until expiry or revoke.
- **Netting consents are capped EIP-712 debits.** A consent binds the exact ordered invoice set (`setHash = keccak256(abi.encode(invoiceIds, payers))`), a `maxDebit` ceiling, and an expiry. Settlement reverts if a debtor's actual net debit exceeds their cap, the consent expired, or the set differs. Settled invoices become Paid, so a consent cannot be replayed. ERC-1271 smart-account signers are supported (`SignatureChecker`).
- **EIP-3009 authorizations are bound to one invoice.** The signed nonce is `authorizationNonce(invoiceId) = keccak256(contract, invoiceId)`, so a relayer cannot redirect a signature to another invoice or amount.
- **Exact-amount approvals only.** The SDK never requests unlimited allowance; `pay`/`payBatch`/netting approve exactly what the call will pull.
- **Fail-closed writes.** Every write is simulated first; reverts surface as decoded contract errors (e.g. `AgentIsRevoked`, `SpendLimitExceeded`, `ConsentDebitExceeded`) and nothing is broadcast.
- **Testnet keys are throwaways.** This SDK targets a testnet deployment. Never point testnet example keys at a network with real value.

## Testnet addresses & faucets

| | |
|---|---|
| Chain | QDay Aevum Testnet, id **44005** |
| RPC | `https://rpc-test.qday.info` |
| Explorer | https://explorer-test.qday.info |
| AevumPayV2 | `0xea545EB6131951670C311D16B4E08BEf52D86575` |
| AevumPayV4 (SDK default) | `0x54f2eef29193f2d0d084e02961ca350fcd96a6a2` |
| AevumSubscriptions | `0x0b28340fb62882cd0724620d4440d20ed2e18ea7` |
| ERC-8004 identity | agent identityId **9** |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| Faucets | https://faucet.qday.info/en · QDay Discord `/faucet` |

Aevum quirks worth knowing: the EVM is **Shanghai** (no MCOPY/TSTORE/blobs — compile contracts accordingly); `eth_getLogs` is capped at **1,000 blocks** per call (`getLogsChunked` handles it); there is **no WebSocket RPC** (poll HTTPS); `eth_estimateGas` badly underestimates netting/batch calls, so the SDK floors gas limits per function (`DEFAULT_GAS_FLOORS` — only `gasUsed` is charged, so a generous limit costs nothing).

## Runnable examples

In the repo's `examples/` folder (each runs end-to-end against testnet with throwaway keys and verifies events + balances):

```bash
cd examples && npm install
node merchant-example.mjs   # create → pay → verify; plus gasless EIP-3009 relay
node agent-example.mjs      # capped agent pays → revoke → payment reverts on-chain
node netting-example.mjs    # 4 parties, 6 invoices, gross 0.017 → 0.004 moves
```

## Contract versions

The SDK ships all contract generations. The default client targets **AevumPayV4** — human approval queue (24h TTL), confirmation-of-payee name skeletons with timelock, atomic subscriptions via **AevumSubscriptions**, bound to the project's ERC-8004 agent identity (identityId 9), plus the whole V3 surface (batch creation, netting, sub-agent delegation, guardian kill-switch). V2/V3 remain selectable by constructing the client with `{ address: AEVUM_PAY_V2_ADDRESS }` / `{ version: 3 }`; V4-only methods revert with a clear error on an older client. All ABIs live in one module (`src/abi.ts`, generated from the Foundry artifact by `scripts/gen-abi.mjs`); a future version drops in by regenerating that module and re-pointing the `AEVUM_PAY_ADDRESS` alias — the client surface stays the same shape.

## License

MIT
