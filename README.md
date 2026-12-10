# Aevum Pay

Stablecoin (tUSD8) invoice payments for humans and AI agents on the QDay Aevum
testnet — built for **Aevum Builder Challenge #1** (DoraHacks, QDay).

- **Human:** create an invoice (amount, memo, due date) → share the link or QR
  code → buyer pays the exact amount, on-chain receipt (`Paid` event).
- **AI agent:** registered on-chain with a **spending limit + expiry**; pays
  invoices autonomously (gasless via EIP-3009, relayer submits) but can never
  exceed its limit, and the owner can revoke it instantly.
- **No escrow:** the contract never holds anyone's funds — every payment moves
  atomically from payer to merchant.

> Status: contract **deployed + verified on Aevum testnet** — AevumPay
> `0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13` ([explorer](https://explorer-test.qday.info/address/0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13)),
> deploy tx `0x8c3f46dd3cd333aabedcdbe329736abfb2e487e12e76b1f40a3a2c4814871109`
> (block 4,483,675; 2,393,946 gas @ 1 gwei). `forge test` 100% passing —
> **116 tests, 0 failures** (45 unit + 64 adversarial incl. 6 fuzzers at
> 10,000 runs + 4 stateful invariants over 128,000 calls + 6 fork vs real
> tUSD8; see [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md)), 0 warnings,
> Shanghai-safe bytecode. Frontend: `pnpm typecheck` + `pnpm build` green,
> 13/13 local E2E checks passing. **All 6 testnet flows verified on-chain**
> (standard pay, gasless pay, agent pay, agent gasless, refund, cancel — see
> [ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §C), **17/17 live attack
> transactions refused on-chain** (2 Dec 2026, §F), and **demo video
> recorded on the real testnet UI** (see below).
>
> **V2 (3 Dec 2026):** AevumPayV2
> `0xea545EB6131951670C311D16B4E08BEf52D86575`
> ([explorer](https://explorer-test.qday.info/address/0xea545EB6131951670C311D16B4E08BEf52D86575),
> deploy tx `0xb93e33900c56442d825dcdeee13fac0b6d21c4805715914ac7f7490ba8213409`,
> block 4,735,259, source verified) adds non-custodial multilateral
> netting, batch pays, agent payee allowlists, merchant names, x402
> payments, an MCP server, and ML-DSA-65 attestation anchors. Suite grows
> to **188 tests, 0 failures**; **16/16 live v2 attacks refused on-chain**;
> 90 payments netted live (1.83 tUSD8 gross → 0.43 moved). Evidence: §G.
>
> **V3 (4 Dec 2026):** AevumPayV3
> `0x72dd648737ded62a2bd101d4d4df9eb74319a3b4`
> ([explorer](https://explorer-test.qday.info/address/0x72dd648737ded62a2bd101d4d4df9eb74319a3b4),
> deploy tx `0xff0cf2594fe5cc136331f0f6d896fe97f9d97ea70c26b7a2353933639c9355a0`,
> block 4,863,145) adds batch invoice creation (128/tx), 128-invoice
> netting sets, **hierarchical sub-agent delegation** (sub payments debit
> every ancestor's gross budget; ancestor revoke kills the subtree) and a
> **guardian kill-switch** (revoke-only, cannot spend). Suite: **206 tests,
> 0 failures**. Live epoch run: **12,288 payments netted in
> 96 settlements** on testnet (24.578 tUSD8 gross →
> 1.633 moved, 93.4% never moved), every settlement receipt committed in
> `tools/v3-epoch-results.json` and independently re-verifiable from
> `NetSettled` events (`examples/v3-verify-epoch.mjs`). Delegation +
> guardian demo live: sub-agent paid an invoice with chain debiting, then
> the guardian kill-switch revoked the parent and the sub's next payment
> reverted. Evidence: §H.
>
> **V4 (5 Dec 2026):** AevumPayV4
> `0x54f2eef29193f2d0d084e02961ca350fcd96a6a2`
> ([explorer](https://explorer-test.qday.info/address/0x54f2eef29193f2d0d084e02961ca350fcd96a6a2),
> block 4,907,796, source verified) + AevumSubscriptions
> `0x0b28340fb62882cd0724620d4440d20ed2e18ea7` (block 4,907,800, source
> verified) add a **human approval queue** (agent payments above a
> per-payment auto-approve limit wait for the owner; approval re-runs
> every rail), **Confirmation-of-Payee name skeletons** (lookalikes fold
> to one skeleton; name changes timelocked 24h), **recurring
> subscriptions** (human- and agent-funded; each period creates+paid its
> invoice atomically; missed periods forgiven, never stacked), and
> **ERC-8004 agent-identity binding** (demo agent registered live,
> identityId 9). Suite: **255 tests, 0 failures** (244 forge + 11 fork).
> All 11 V4 flows proven live on testnet (queue approve/reject, sub-agent
> chain debit through the queue, 3-period human subscription + refund,
> agent-funded subscription, gasless pay, zero-move netting cycle).
> V4 epoch run: **8,192 more payments netted in 64 settlements**
> (16.386 tUSD8 gross → 1.088 moved, 93.4% never moved), independently
> re-verified from `NetSettled` events — **21,383 payments netted live
> across V2+V3+V4**. Evidence: §I.
>
> **Epoch-2 (10–11 Dec 2026): 558,720 more payments settled in 4,365
> settlements** (1,117.439 tUSD8 gross → 19.232 moved, 98.28% never
> moved; blocks 5,324,749–5,362,335), independently re-verified from
> `NetSettled` events with custody zero throughout — **580,103
> payments netted live in 4,654 settlements across V2+V3+V4+epoch-2**.
> Evidence: §I epoch-2 addendum. SDK published on npm:
> `npm i @aevum-pay/sdk` (@aevum-pay/sdk@0.1.0, V4-default).

### Activity you can audit, not a loop counter

Raw payment counters are easy to inflate: a handful of agents trading
in a circle every 20 seconds racks up hundreds of thousands of
"payments" while a dashboard stays open (the clearing-house demo in
this challenge describes exactly that mechanism in its own write-up:
six agents, 20-second rounds, "agents only trade while someone has
the dashboard open"). Aevum Pay's counter grows differently — each
unit is an invoice with a creator, a designated payer, an amount, and
a settlement a judge can replay from the chain, at 128 invoices per
settlement (the protocol's own safety cap), with human-approval and
payee-confirmation layers around it. Every one of the **580,103
payments netted live (4,654 settlements, re-verified from
`NetSettled` events)** is an invoice payment settled atomically with
EIP-712 consent from every net debtor.

What Aevum Pay ships that a netting loop does not:

| Capability | Aevum Pay (live, tx-linked) | Loop-style netting demos |
|---|---|---|
| Human approval queue for agent payments (24h TTL) | ✅ V4, live demo `/approvals` | ❌ |
| Confirmation-of-Payee name skeletons + 24h timelocked name changes | ✅ lookalike `m0dtd0ct0r` resolves to the real merchant | ❌ |
| Recurring subscriptions (human- and agent-funded, atomic invoice per period) | ✅ live demo `/subscriptions` | ❌ |
| Post-quantum attestation | ✅ **ML-DSA-65 anchors live on-chain** (hash == keccak256(sig), off-chain verify ✓) | roadmap item |
| ERC-8004 agent identity | ✅ identityId 9 registered + bound live | session-key allowlist |
| Test suite | **255 tests, 0 failures** (244 forge + 11 fork, incl. attack suite) | ~90 mixed |
| Track fit | Invoice Payments: invoices, refunds, subscriptions, CoP | agent-to-agent loop only |

Netting is table stakes — we do it too (580,103 payments, 98.28% of
epoch-2 gross value never moving). The difference is everything
around it that a real payment product needs before a human trusts an
agent with money: approval, payee confirmation, recurring billing,
refunds, and post-quantum-ready attestations — all live on Aevum
testnet today, each with an explorer link in `ONCHAIN-EVIDENCE.md`.

## Demo video (2:03)

[`web/demo-video/aevum-pay-demo.mp4`](web/demo-video/aevum-pay-demo.mp4)
(1280×720, H.264 + AAC, 15.6 MB) — narrated walkthrough of every feature:
human flow (create invoice → payment link + QR → standard pay → gasless
pay) and agent flow (register agent → pay as agent → revoke) plus
dashboard, activity feed and receipt. **Every frame is the real production
UI on the Aevum testnet** — no mock, no fork footage. The three demo
invoices (0.5 tUSD8 each) and the `demo-bot` agent are all verifiable
on-chain in [ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §D (pay txs
`0xb5d1ba02…`, `0xa593f65f…`, `0x339b8d32…`). Footage stills +
manifest: [`web/demo-shots/`](web/demo-shots/) · narration:
[`web/demo-narration.txt`](web/demo-narration.txt).

## Live demo

[https://aevum-pay.vercel.app](https://aevum-pay.vercel.app)
— the full app on Vercel, connected to the deployed AevumPay contracts on
the Aevum testnet. Try every flow in the browser, no local setup needed:
create an invoice, pay it (standard or gasless), register an agent, check
the dashboard and receipts. The **Netting page** (live settlements,
open-invoice picker, on-chain preview, consent signing), the v4
**Approvals page** (human approval queue for agent payments) and
**Subscriptions page** (plans, subscribe, collect), and the **x402**
routes ship in this repo (`web/src/app/netting`, `web/src/app/approvals`,
`web/src/app/subscriptions`, `web/src/app/api/x402`) and are proven
against the testnet (§G, §I). Machine-readable discovery for agents:
[`/llms.txt`](https://aevum-pay.vercel.app/llms.txt) and
[`/.well-known/mcp.json`](https://aevum-pay.vercel.app/.well-known/mcp.json).
Testnet only — get tQDAY + tUSD8 from the QDay Discord faucet first.

## Live on testnet — what was actually proven

| Flow | Result | Gas |
| --- | --- | --- |
| Standard pay (`pay`) | ✅ Paid, seller +0.5 tUSD8 | 105,744 |
| Gasless pay (`payWithAuthorization`) | ✅ Paid, relayer paid gas | 151,352 |
| Agent pay (`payAsAgent`) | ✅ Paid, `spent` tracked on-chain | 137,241 |
| Agent gasless (`payAsAgentWithAuthorization`) | ✅ Paid, relayer paid gas | 161,233 |
| Refund | ✅ Paid → Refunded, buyer repaid | 67,791 |
| Cancel invoice | ✅ Open → Cancelled, later `pay` reverts | 47,933 |

All flows run twice: once in the local E2E suite (§B, anvil + MockUSD8,
13/13) and once against the deployed contract + real tUSD8 (§C, 30 Nov
2026). Full tx hashes, blocks and explorer links:
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md).

### And the attacks that failed

Proving the honest path is half the job. On 2 Dec 2026 we fired **17 attack
transactions at the deployed contract** — wrong amounts, double payments,
agent impersonation, over-limit agent spends, garbage signatures, revoked
agents (including a pre-signed gasless authorization submitted *after* the
revoke), double refunds — and **17/17 were refused on-chain** with a named
error each, while the 10 honest transactions in the same run all succeeded
and the contract's tUSD8 balance stayed 0. Every refusal is a failed
transaction you can open in the explorer:
[docs/ATTACK-TEST.md](docs/ATTACK-TEST.md) ·
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §F. V2 repeated the exercise
(16/16 refused, §G), and on 10 Dec 2026 the V4 campaign ran live:
**215/215 attack transactions refused on-chain** across 13 categories
(approval queue 41, confirmation-of-payee 39, core 26, agent rails 25,
subscriptions 25, netting 22, batch 11, delegation 6, gasless 5, wiring 5,
guardian 4, attestation 4, identity 2), each mined with status 0 and a
decoded named error, while **324 genuine control transactions** in the
same run all succeeded and both contracts' tUSD8 balances stayed 0.
Combined live refusals across V1–V4: **248**. Full record:
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §J ·
`tools/v4-attack-results.json` · rerun `examples/v4-attack-campaign.mjs`.

## What Aevum Pay does

More than a payment button — the full stack, in one app:

- **Invoices:** create with amount / memo / due date; shareable payment link +
  QR code; exact-amount enforcement; single payment; refund & cancel.
- **Dashboard:** totals received, open / paid / refunded / cancelled / expired
  counts, volume, recent activity — all read from chain events.
- **Invoice management:** list, search, filter by status, sort, expiry
  countdown, CSV export.
- **Agents:** register many agents (name, spend limit, expiry); per-agent
  spent/limit progress; one-click approve + instant revoke; payment history
  per agent. V2 adds an optional **payee allowlist** per agent. V4 adds a
  **human approval queue**: payments above the agent's auto-approve limit
  wait for the owner's approve/reject (24h TTL, rails re-checked on
  approval), plus **ERC-8004 identity binding** per agent.
- **Merchant names (confirmation of payee, v2+v4):** register a unique name
  bound to your address on-chain; the pay page shows name + address read
  from the contract before anyone signs. V4 makes names unique by
  **confusable skeleton** (`m0dtd0ct0r`, `MODT-DOCTOR` and `modtdoctor`
  are the same name) and timelocks name changes for 24h, with the pending
  change shown on the pay page and in x402 responses.
- **Subscriptions (v4):** recurring plans collected period-by-period —
  every collect creates and pays that period's invoice atomically, missed
  periods are forgiven (never stacked), and subscriptions can be funded by
  an agent inside its spend rails.
- **Batch settlement (v2):** pay many invoices in one transaction
  (`payBatch` / `payBatchAsAgent`) with exact-amount enforcement per invoice.
- **Non-custodial netting (v2):** settle a whole set of invoices atomically
  moving only net amounts (`settleNet` / `settleNetAsAgent`) — cycles cancel,
  the contract balance stays 0, every net debtor signs an EIP-712 consent
  for the exact set. See [docs/NETTING.md](docs/NETTING.md).
- **x402:** every invoice is payable over HTTP 402
  (`/api/x402/invoice/<id>`); an MCP server (`examples/mcp-server.mjs`) lets
  an AI assistant create, pay and net invoices with a scoped agent key.
- **Post-quantum attestation (v2):** anchor an ML-DSA-65 signature hash to
  an invoice (`anchorAttestation`, `examples/pq-attest.mjs`); netting
  consents verify via ERC-1271, so PQ smart accounts can authorize
  settlement without a contract change.
- **Receipts:** per-invoice page readable from the chain, shareable link,
  print / save as PDF, explorer links.
- **Activity feed:** live event feed from the contract (auto-refresh 15 s)
  with type filters.
- **Gasless payments:** EIP-3009 via the relayer (`/api/relay`) for humans
  (`payWithAuthorization`) and agents (`payAsAgentWithAuthorization`) —
  amount read from the invoice on-chain, simulated first, rate-limited +
  daily-capped.

### How it compares

Neutral feature comparison with the two narrower shapes a payment app can
take (escrow-only, payment-gate-only). Aevum Pay aims to cover the whole
flow, not one step of it.

| Feature | Aevum Pay | Escrow-only | Payment-gate-only |
| --- | --- | --- | --- |
| Invoices (amount, memo, due date) | ✅ | — | — |
| Payment link + QR code | ✅ | — | partial (link only) |
| Exact-amount + single-payment enforcement | ✅ | — | ✅ |
| On-chain receipt per payment | ✅ | partial | ✅ |
| Dashboard + invoice management + CSV | ✅ | — | — |
| AI agent registry (ERC-8004-style) | ✅ | partial (agent escrow) | — |
| Agent spend limit + expiry + instant revoke | ✅ | — | — |
| Gasless EIP-3009 (human + agent) | ✅ | — | ✅ |
| Live activity feed from contract events | ✅ | — | — |
| No escrow (funds never held) | ✅ | — (holds funds) | ✅ |

### How it compares to the other Challenge builds

Checked 30 Nov 2026, updated 10 Dec 2026 against the public pages/repos of
the other builds (builds stay open until 11 Dec, so this table can move).
The 5 Dec sweep found two new serious entrants — **Clerk** and **Parapet** —
and Aevum Pay V4 (§I) answers the gaps they opened. The 10 Dec sweep found
**Otto**, the strongest refused-count case in the field (224 refused,
285 tests); the V4 live attack campaign (§J, 215/215 refused, 248 combined
with §F+§G) answers it the same day.

|  | Aevum Pay | Aevum Clearing House | Clerk | Parapet | Otto | PayWarden | Brake | Lamplight Escrow | AutoTasker Hub | x402-aevum | SurePay |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Focus | invoices + agents + netting + subscriptions | agent-payment netting (custodial ledger) | agent payments, adversarially evaluated | confirmation of payee | agent payments (ERC-4337 session keys) | AI payroll | payroll stop-payment | escrow | x402 data sales | HTTP-402 gate | payee-verified invoices |
| Live public demo | ✅ aevum-pay.vercel.app | ✅ live clearing floor | ✅ approval page + judge sandbox | ✅ (demo data) | ✅ MCP server + open challenge | ✅ paywarden.me | ✅ app.brake.edycu.dev | — (video only) | ✅ Vercel + tunnel | — | not found |
| Contract deployed | ✅ v1–v4 + subscriptions, source verified | ✅ (source not explorer-verified) | ✅ source-verified | ✅ source-verified | ✅ (page claim) | ✅ | ✅ | ✅ | ✅ (2 contracts) | — (blocked on gas) | ✅ (2 contracts, 30 Nov) |
| Invoices + receipts | ✅ link + QR + receipt page | — (vouchers, no invoices) | ✅ invoice processing (160-invoice eval) | — ("decided, not built") | ✅ signed EIP-712 invoices | payslip NFT (payroll) | — | — | — | — | ✅ (claimed) |
| Agent payments with spend limit + revoke | ✅ + allowlist + sub-agent delegation + guardian | ✅ session caps + strikes | ✅ + approval page | ✅ approval window | ✅ session keys + caps | propose-only + owner signs | veto-only (cancel) | escrow release | per-request x402 | — | unknown |
| Human approval queue (threshold escalation) | ✅ v4: queue + re-checked rails, guardians cannot approve | — | ✅ approval page | ✅ 24h approval window | — | owner signs every line | — | — | — | — | unknown |
| Confirmation of payee | ✅ v4: skeleton-unique names + 24h timelocked changes | — | extractor grounding | ✅ lookalikes + hash lock + timelock | identity-gated payees (no skeletons/timelock) | — | — | — | — | — | ✅ (claimed) |
| Subscriptions | ✅ v4: human + agent-funded, atomic per-period invoices | — | — | — | — | recurring payroll runs | — | — | — | — | unknown |
| ERC-8004 agent identity | ✅ v4: live registry binding (id 9) + MCP discovery | — | ✅ identity reads | — | identity gate (ERC-8004 not named) | — | — | — | — | — | unknown |
| Gasless EIP-3009 | ✅ human + agent | ✅ deposits only | unknown | — (simulated only) | unknown | — | — | — | ✅ (x402 settle) | ✅ (not live) | unknown |
| Netting / batch settlement | ✅ non-custodial netting (128-sets) + batch, balance 0 | ✅ multilateral netting inside a collateral ledger (holds funds) | — | — ("decided, not built") | — | batch payday | Multicall3 batch | — | batch charges | — | unknown |
| Adversarial proof | ✅ 248 live attack txs refused (§F+§G+§J: 215 vs V4 + 324 genuine controls) + 255 tests (94 adversarial + fuzz 10k + invariants + v4 misuse suite) | ✅ 49 forge tests + invariants + Slither + live inject demo | ✅ 130/130 attack lines refused, 55/55 genuine paid (testnet eval) | ✅ 187 hostile attempts on-chain + 444 tests | ✅ 224 refused + 285 tests (164 unit + 121 fork) + 108-case injection eval, 0/46 paid | ✅ 71/71 attack txs refused + 138 tests | ✅ injection suite | E2E claimed | — | — | not found |
| Demo video | ✅ 2:03, real testnet UI | — (live floor instead) | ✅ 3:01 | ✅ | unknown | ✅ 3:08 + 30 s cut | ✅ 3:00 YouTube | ✅ | unknown | unknown | not found |
| On-chain evidence doc | ✅ §A–J + ATTACK-TEST + NETTING + JUDGING | ✅ JUDGING + SECURITY + evidence tab | ✅ eval record | ✅ | unknown | ✅ ATTACK-TEST + security review | ✅ tx hashes in writeup | ✅ E2E claimed | ✅ ONCHAIN-EVIDENCE | — | not found |

Brake's idea is genuinely different and good — the agent gets the *cancel*,
not a key that can pay (EIP-3009 `cancelAuthorization`), with a measured
injection suite. PayWarden makes the strongest payroll case in the field:
workers sign their own pay lines, so an injected line is impossible rather
than capped. The Clearing House makes the strongest raw-scale case: its
live node reports ~623k payments netted with 96.7% of value never moving —
inside a collateral ledger the contract holds, so sellers carry settlement
risk Aevum Pay's direct transfers never create. Clerk makes the strongest
adversarial-eval case (130/130 attack lines refused with genuine payments
still landing) and Parapet the deepest payee-verification case; V4 answers
both directly — a human approval queue whose approval re-runs every rail,
skeleton-unique payee names with timelocked changes, and a 49-test misuse
suite naming every refusal — while keeping the parts neither has:
non-custodial netting at epoch scale, subscriptions, and the full
invoice→receipt flow. Otto (10 Dec) makes the strongest refused-count case
— 224 refusals and 285 tests behind ERC-4337 session keys — and the V4
campaign answers it on the same axis: 215/215 live attacks refused with
324 genuine controls succeeding (§J, 248 combined with §F+§G), across
surfaces Otto does not have (netting, subscriptions, approval queue,
CoP skeletons with timelocked changes). Aevum Pay's core claim is unchanged: the merchant
fixes the invoice terms on-chain, so an agent (hijacked or prompt-injected)
cannot invent a payee or an amount; it can only settle real invoices at
their exact amounts, inside its session rails — and when invoices form a
cycle, `settleNet` settles the whole set atomically moving only the nets,
with the contract holding nothing before or after. The attack evidence for
those claims is in [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md) and
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §F–I — see below.

### Netting and batch settlement (v2)

Agents that invoice each other in loops should not pay a transaction per
invoice, nor park collateral in a clearing contract. AevumPayV2 settles a
set of invoices in one transaction:

- **`settleNet`** — multilateral netting: the contract computes every
  party's net position across the set and moves only the nets, debtor →
  creditor directly. A 3-party cycle of equal invoices settles with
  **zero tUSD8 moved**; every invoice still flips to Paid with its own
  receipt. Each net debtor signs an EIP-712 consent bound to the exact
  invoice set and a max debit (ERC-1271 verified, so smart accounts —
  including future ML-DSA accounts — can consent).
- **`settleNetAsAgent`** — the same, with an agent's entries governed by
  its rails and counted **gross** against its spend limit, so cycles
  cannot launder a limit.
- **`payBatch` / `payBatchAsAgent`** — many invoices, one transaction,
  exact amount each. Measured live: 354,996 gas vs 547,835 for five
  individual pays — **36.0% cheaper** (§G).

Measured on the live testnet (tx hashes and gas in
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §G): a 3-party cycle settled
with **0 tUSD8 moved** (gross 0.30, balances unchanged); an asymmetric pair
moved only the 0.12 net; an agent-netted set charged the agent 0.16 gross
while 0.18 moved; a 10-epoch 6-actor swarm settled 80 payments in 20
settlement transactions (0.80 gross → 0.10 moved). Across the evidence run:
**90 payments, 1.83 gross → 0.43 moved (76.5% never moved)**, and 16/16
live v2 attack transactions refused on-chain. A follow-up scale run
(20 actors, 25 epochs) netted **800 more payments in 100 settlements**
(1.90 gross → 0.501 moved). Chain-wide at block 4,745,451, verified by two
independent event reads: **129 settlements, 903 payments, 6.29 → 1.531
(75.7% never moved)**. The V3 epoch run then netted **12,288 payments in
96 settlements** (24.578 → 1.633, 93.4% never moved; §H), and the V4 epoch
run **8,192 payments in 64 settlements** (16.386 → 1.088, 93.4% never
moved; §I), and epoch-2 (10–11 Dec) **558,720 payments in 4,365
settlements** (1,117.439 → 19.232, 98.28% never moved; §I addendum) —
**580,103 payments netted live in total**, every settlement
re-verifiable from `NetSettled` events with the contract balance at 0
throughout.
Design and honest limits: [docs/NETTING.md](docs/NETTING.md).

### Safety: least privilege by design

- **The agent cannot invent a payment.** A cap says "you can lose at most
  this much"; AevumPay goes further. `payAsAgent` takes only an `invoiceId`
  — no recipient, no amount. The payee and amount were fixed by the merchant
  in `createInvoice`, the contract reads them from storage, enforces the
  exact amount, and flips the invoice to Paid before any token moves. A
  prompt-injected agent cannot redirect funds to an attacker address or
  inflate an amount, because the contract gives it no field to set. The
  spend limit, expiry and instant revoke then bound *which* real invoices it
  may settle, and revoke kills even authorizations signed before it.
- **The agent never holds the payer's key.** Agents are registered on-chain
  with a spend limit + expiry, pay only through `payAsAgent` /
  `payAsAgentWithAuthorization`, and the owner can revoke instantly. A
  compromised agent can at most spend up to its remaining limit — and only
  on invoices, never arbitrary transfers.
- **Proven, not claimed.** 248 live attack transactions refused on-chain
  across V1–V4 (17/17 on 2 Dec 2026, 16/16 V2, 215/215 V4 on 10 Dec 2026
  with 324 genuine controls succeeding), 64 adversarial Foundry tests
  (56 attack tests + honest-path controls + fuzzers at 10,000 runs) and
  4 stateful invariants over 128,000 calls — including malleable-signature,
  cross-contract replay and reentrant-token attacks. Full record:
  [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md) ·
  [ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §F/§G/§J.
- **Netting consent is explicit and bounded.** Every net debtor signs an
  EIP-712 consent for the exact invoice set with a max debit and expiry;
  forged, expired, replayed or malleable consents revert, and a settlement
  with a short allowance reverts atomically — no invoice is half-paid.
  Agent entries inside netting count **gross** against the spend limit.
- **No escrow:** the contract never holds funds, so there is no honeypot to
  drain and no release dispute to adjudicate.
- **The gasless relayer** (`/api/relay`) only submits
  `payWithAuthorization` / `payAsAgentWithAuthorization` to our own
  contract, reads the amount from the invoice on-chain, refuses
  already-paid / cancelled / expired invoices, simulates first, and
  rate-limits per IP / payer with a daily cap. It holds only a throwaway
  testnet key funded with 0.1 tQDAY; on serverless the in-memory limits
  reset per instance, so worst case gasless pauses until the relayer is
  refilled — standard pay is unaffected.
- **Every payment leaves an on-chain receipt** (`Paid` event + per-invoice
  receipt page) anyone can verify in the explorer.

## Repo layout

```
aevum-pay/
├── contracts/          # AevumPay.sol (v1) + AevumPayV2.sol + Foundry tests
│   ├── src/AevumPay.sol
│   ├── src/AevumPayV2.sol       # netting, batch, merchant names, allowlists, PQ anchor
│   ├── src/mocks/MockUSD8.sol   # local tUSD8 stand-in (test only)
│   ├── test/AevumPay.t.sol      # unit tests
│   ├── test/AttackSuite.t.sol   # 64 adversarial tests (56 attacks + 6 fuzzers + controls)
│   ├── test/Invariant.t.sol     # stateful invariants (128k handler calls)
│   ├── test/AevumPayV2.t.sol    # v2 unit + mesh-conservation fuzz
│   ├── test/AttackSuiteV2.t.sol # v2 adversarial tests (consent forgery, atomicity…)
│   ├── test/InvariantV2.t.sol   # v2 invariants (contract balance always 0…)
│   ├── test/fork/AevumFork.t.sol# fork tests vs real tUSD8
│   └── script/Deploy.s.sol      # deploy script (broadcast 30 Nov 2026)
├── tools/check-shanghai.mjs    # Shanghai opcode check
├── tools/gen-abi.py            # regenerate web/src/lib/aevumPayAbi.ts
├── web/                # Next.js 16 frontend + relayer
│   ├── src/app/        # landing, dashboard, invoices, pay, agents, netting, activity, receipts, docs, api/x402
│   ├── src/lib/aevumPayAbi.ts  # ABI generated from contracts/out (do not hand-edit)
│   ├── e2e-local.mjs   # 10-flow E2E vs local anvil + MockUSD8
│   └── e2e-evidence.mjs# collect tx hashes + gas from the E2E chain
├── ONCHAIN-EVIDENCE.md # deploy proof + E2E tx hashes + gas numbers (§A–G)
├── JUDGING.md          # seven-criteria judging map
├── examples/           # x402-pay.mjs, mcp-server.mjs, pq-attest.mjs, v2-testnet-evidence.mjs
└── docs/               # ATTACK-TEST.md + NETTING.md
```

## Contracts quickstart

```bash
cd contracts
forge build
node ../tools/check-shanghai.mjs out
forge test --no-match-path 'test/fork/*'          # unit tests
forge test --match-path 'test/fork/*' --fork-url aevum   # fork tests (real tUSD8)
```

Solidity 0.8.24, EVM Shanghai (`evm_version = "shanghai"` in
`contracts/foundry.toml`) — no Cancun opcodes, no Transient storage.

## Contract overview

| Function | Who | What |
| --- | --- | --- |
| `createInvoice(amount, memo, dueAt)` | anyone (merchant) | creates invoice, id = `keccak256(creator, nonce)` |
| `pay(invoiceId, amount)` | buyer | approve + pay, exact amount only |
| `payWithAuthorization(...)` | relayer | gasless EIP-3009 payment, nonce bound to invoice |
| `refund(invoiceId)` | creator | returns tUSD8 to payer, Paid only, once |
| `cancelInvoice(invoiceId)` | creator | Open invoices only |
| `registerAgent(name, agent, spendLimit, expiry)` | owner | register an agent, unique name |
| `revokeAgent(agent)` | owner | instant revoke |
| `payAsAgent(invoiceId, agent)` | agent key | `transferFrom(owner, merchant, amount)` within limit |
| `payAsAgentWithAuthorization(...)` | relayer | gasless agent payment, owner-signed EIP-3009 |

Security: OpenZeppelin `SafeERC20` + `ReentrancyGuard`, checks-effects-
interactions, custom errors, exact-amount enforcement, per-invoice EIP-3009
nonces, agent revoke/expiry/limit checked before any token movement.

## Network

- Aevum testnet, chain ID **44005**, RPC `https://rpc-test.qday.info`
- tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009)
- Explorer `https://explorer-test.qday.info`
- AevumPay `0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13` (deploy block 4,483,675)

## Frontend quickstart

```bash
cd aevum-pay
pnpm install
cd web
pnpm typecheck   # tsc --noEmit, must be clean
pnpm build       # next build --webpack (see note below)
pnpm dev         # http://localhost:3000
```

Config lives in `web/.env.local` (public values only — never a private key):

```bash
NEXT_PUBLIC_CHECKOUT_AEVUM=0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13
NEXT_PUBLIC_AEVUMPAY_V2_AEVUM=0xea545EB6131951670C311D16B4E08BEf52D86575
NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=4483675
NEXT_PUBLIC_NETWORKS=aevum,fork,local
# RELAYER_PRIVATE_KEY=   # server-only; enables gasless mode. Anvil keys work
                         # on local chains only — never on a real network.
```

Local E2E (anvil + MockUSD8 + dev server, 13 checks: 10 flows + 3 relayer
rails) — see `web/e2e-local.mjs` header for the exact commands.

Two build notes, both deliberate:

- **Webpack, not Turbopack.** `next build` (Turbopack) fails in this pnpm
  layout on `next/font/google` (`Can't resolve
  '@vercel/turbopack-next/internal/font/google/font'`, 500s every page in
  `next dev` too). The production build therefore runs
  `next build --webpack`, which is green.
- **Self-hosted fonts.** Inter / Inter Tight / JetBrains Mono (OFL) live in
  `web/public/fonts/` as woff2, loaded with `@font-face` in `globals.css`.
  The app never fetches Google Fonts at runtime — `next/font/google` is not
  used anywhere.

## Credits

- Built on the pattern of the QDay starter kit `Checkout.sol` (MIT) and its
  `MockUSD8` / `Signing` test helpers — invoice logic, agent registry and
  spending limits are written from scratch in `AevumPay.sol`.
- OpenZeppelin Contracts 5.1.0 (MIT), Foundry / forge-std (MIT/Apache-2.0).

## License

MIT — ModtDoctor Team. See [LICENSE](LICENSE).
