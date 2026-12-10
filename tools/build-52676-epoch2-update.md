# Build 52676 epoch-2 update — paste-ready (10 Dec 2026)

Numbers filled 11 Dec 2026 from the independent verification
(`examples/v4-verify-epoch2.mjs`: epoch-2 files match chain per-tx,
0 mismatches; chain window also contains 5 foreign small
settlements / 13 payments from the §J campaign, excluded).
Paste-ready. Browser step (parent): dorahacks.io/build/52676,
sign in via "Continue with Github" as Ibnu3456787 (Env2), replace
the V4 headline block with the text below, save, verify public
page shows 580,103 + npm line. X thread link: insert at the
placeholder if Habib's link arrives before the edit; otherwise
delete that line.
npm line: @aevum-pay/sdk@0.1.0 PUBLISHED 10 Dec 2026 10:57Z —
registry returns 200, dist-tags.latest 0.1.0 (re-verified 11:19Z).
Use the published wording below. X thread: Habib posting 10 Dec
tagging @QDayOfficial — insert the post link he sends at the
marked placeholder if it arrives before the freeze edit.

---

## Aevum Pay — epoch-2 scale run (10 Dec 2026)

**580,103 payments netted live on Aevum testnet** — epoch-2
(10 Dec) settled **558,720 invoice payments in 4,365
on-chain settlements** (128 invoices per settlement, the contract's
`MAX_NET_SET`), 1,117.439 tUSD8 gross → 19.232 actually moved
(98.28% never moved). Combined with V2+V3+V4 (21,383 payments /
289 settlements), Aevum Pay has now netted **580,103 payments
in 4,654 settlements**, every one a real testnet
transaction re-verifiable from `NetSettled` events
(`examples/v4-verify-epoch2.mjs`; receipts in
`tools/v4-epoch2-g0-results.json` + `v4-epoch2-g1-results.json`).
Sample settlements: first
`0x03930425b0b2006f7919db71d1512beebeb8288aa48c65c435bdeb371417bba9`
(block 5,324,749), last
`0xa78f1bad0ca5a3c9754222ed4757ca6bd01271cf703a185b4effd395fa70f746`
(block 5,362,335). The contract held **0 tUSD8
after every settlement** — custody-zero checked in-script per set
and re-verified independently.

Every payment in these numbers is an **invoice payment**: created
on-chain (`createInvoicesBatch`), designated a payer, netted only
with EIP-712 consent from every net debtor, and flipped to `Paid`
atomically — either every invoice in a set settles or the whole
transaction reverts. No collateral ledger, no operator, no
off-chain voucher book: the chain is the record, and a judge can
replay any settlement from its tx hash.

## Activity you can audit, not a loop counter

Raw payment counters are easy to inflate: a handful of agents
trading in a circle every 20 seconds racks up hundreds of
thousands of "payments" while a dashboard stays open (the
clearing-house demo in this challenge describes exactly that
mechanism in its own write-up: six agents, 20-second rounds,
"agents only trade while someone has the dashboard open").
Aevum Pay's counter grows differently — each unit is an invoice
with a creator, a designated payer, an amount, and a settlement a
judge can replay from the chain, at 128 invoices per settlement
(the protocol's own safety cap), with human-approval and
payee-confirmation layers around it.

What Aevum Pay ships that a netting loop does not:

| Capability | Aevum Pay (live, tx-linked) | Loop-style netting demos |
|---|---|---|
| Human approval queue for agent payments (24h TTL) | ✅ V4, live demo `/approvals` | ❌ |
| Confirmation-of-Payee name skeletons + 24h timelocked name changes | ✅ lookalike `m0dtd0ct0r` resolves to the real merchant | ❌ |
| Recurring subscriptions (human- and agent-funded, atomic invoice per period) | ✅ live demo `/subscriptions` | ❌ |
| Post-quantum attestation | ✅ **ML-DSA-65 anchors live on-chain** (hash == keccak256(sig), off-chain verify ✓, tx `0xd503114c…`) | roadmap item |
| ERC-8004 agent identity | ✅ identityId 9 registered + bound live | session-key allowlist |
| Test suite | **255 tests, 0 failures** (244 forge + 11 fork, incl. attack suite) | ~90 mixed |
| Track fit | Invoice Payments: invoices, refunds, subscriptions, CoP | agent-to-agent loop only |

Netting is table stakes — we do it too (580,103 payments,
98.28% of gross value never moving in epoch-2). The
difference is everything around it that a real payment product
needs before a human trusts an agent with money: approval, payee
confirmation, recurring billing, refunds, and post-quantum-ready
attestations — all live on Aevum testnet today, each with an
explorer link in `ONCHAIN-EVIDENCE.md`.

## Contracts (unchanged, source-verified)

- **AevumPayV4** `0x54f2eef29193f2d0d084e02961ca350fcd96a6a2` —
  human approval queue (24h TTL), CoP skeletons + 24h timelock,
  ERC-8004 binding (identityId 9), 128-invoice netting sets
- **AevumSubscriptions** `0x0b28340fb62882cd0724620d4440d20ed2e18ea7`
  — atomic recurring subscriptions
- **Tests:** 255 green (244 forge + 11 fork), incl. attack suite
- **SDK:** published on npm — `npm i @aevum-pay/sdk`
  (@aevum-pay/sdk@0.1.0, V4-default; simulate-before-broadcast
  writes, exact-amount approvals)
- **X thread:** X_THREAD_LINK_PLACEHOLDER (Habib's 10 Dec thread
  tagging @QDayOfficial — insert link when received; omit line if
  not received by freeze)
- **Demo:** https://aevum-pay.vercel.app (`/approvals`,
  `/subscriptions`, `/netting`)
- **Evidence:** `ONCHAIN-EVIDENCE.md` §I + epoch-2 addendum ·
  repo https://github.com/Ibnu3456787/aevum-pay
