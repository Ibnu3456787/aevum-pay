# Judging map — Aevum Pay

Where each of the seven Aevum Builder Challenge #1 criteria is answered in
this repository. Everything below is on the Aevum testnet (chain 44005)
with the real tUSD8; numbers are re-checkable from the links given.

**Contracts:** AevumPay v1 `0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13`
(source verified) · AevumPayV2 `0xea545EB6131951670C311D16B4E08BEf52D86575`
(source verified) · AevumPayV3 `0x72dd648737ded62a2bd101d4d4df9eb74319a3b4`
(batch creation, 128-invoice netting, sub-agent delegation, guardian
kill-switch) — see [ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §G/§H.
**SDK:** `@aevum-pay/sdk` in `packages/sdk` (typed V2+V3 client, runnable
testnet examples). **Docs:** https://aevum-pay.vercel.app/docs
**Live demo:** https://aevum-jmjprdj90-james-projects-319fda44.vercel.app
**Demo video (2:03, real testnet UI):** `web/demo-video/aevum-pay-demo.mp4`

| # | Criterion | Where to look |
| --- | --- | --- |
| 1 | **User experience and presentation** | One app, both audiences: merchants create an invoice (amount / memo / due date) and share a link or QR code; buyers pay the exact amount in one signature (gasless) or one approval; the dashboard, invoice manager (search / filter / sort / CSV export), agent console (register, limit progress, revoke), live activity feed and printable receipts all read from chain events. The pay page shows the merchant's registered name and address read from the contract before anyone signs — confirmation of payee by construction. Mobile layouts included (`web/shots-pay-mobile*.mjs`). |
| 2 | **Demo clear and well-structured** | The 2:03 video walks the real production UI on the live testnet: create → link + QR → standard pay → gasless pay → register agent → agent pay → revoke → dashboard / activity / receipt. Every transaction in the video is listed with hashes in ONCHAIN-EVIDENCE §D. The live demo runs the same flows against the deployed contracts, and `docs/NETTING.md` scripts the 3-agent netting cycle end to end. |
| 3 | **Comprehensive documentation** | [README.md](README.md) (architecture, contract overview, quickstarts, honest comparison table), [ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §A–G (deploy proof, local E2E, testnet flows, video flows, tests, live attack suite, v2 netting), [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md), [docs/NETTING.md](docs/NETTING.md), this map. Every claim carries a tx hash, block, or test name. |
| 4 | **Innovation and originality** | Three ideas compose: (a) **the agent cannot invent a payment** — `payAsAgent` takes only an `invoiceId`; payee and amount were fixed by the merchant on-chain, so a hijacked agent can only settle real invoices at exact amounts inside its rails; (b) **non-custodial multilateral netting** — `settleNet` settles a whole set of invoices atomically moving only net amounts payer→merchant, contract balance 0 before and after (no collateral ledger, no operator to trust, no settlement window where a seller holds a promise instead of money); (c) **consent that is post-quantum-ready** — netting consents verify through ERC-1271 `SignatureChecker`, so an ML-DSA smart account can authorize settlement without a contract change, and merchants can anchor an ML-DSA-65 attestation hash to an invoice (`anchorAttestation`, `examples/pq-attest.mjs`). |
| 5 | **Technical quality and platform integration** | Solidity 0.8.24, Shanghai-safe bytecode (checked by `tools/check-shanghai.mjs`), OpenZeppelin SafeERC20 + ReentrancyGuard, EIP-3009 nonces bound per invoice, EIP-712 netting consents bound to the exact invoice set. Tests: **206 passing, 0 failing** — v1 116 (45 unit + 64 adversarial incl. fuzzers at 10,000 runs + a 4-invariant campaign over 128,000 calls + 6 fork vs real tUSD8) + v2 72 (36 unit + 30 adversarial + a 4-invariant campaign + 5 fork; mesh-conservation fuzzer at 10,000 runs; see §G) + v3 18 (batch creation, 128-set settlement vs `previewNet`, sub-agent chain debiting, revoke cascade, guardian kill-switch; see §H). Live scale proof: **12,288 payments netted in 96 settlements** on testnet (V3 epoch run, §H) plus 903 payments / 129 settlements on V2 (§G) — **13,191 payments netted live in total**, all re-verifiable from `NetSettled` events. Frontend: `pnpm typecheck` + production build green, 13/13 local E2E, relayer simulates first and reads amounts on-chain. Aevum specifics handled: 1,000-block `eth_getLogs` cap (chunked reads), `eth_estimateGas` underestimation (padded explicit limits), legacy txs, Shanghai opcode discipline. |
| 6 | **Real-world utility and market potential** | Invoices are the payment primitive businesses already use; Aevum Pay covers the whole flow (issue → share → pay → receipt → refund → reconcile via CSV/activity) for humans and for AI agents under spend rails. Netting and batch settlement cut the cost of agent-to-agent invoice cycles (measured in §G) without custody. x402: every invoice is payable over HTTP 402 (`/api/x402/invoice/<id>` returns the payment requirements, settles the signed EIP-3009 authorization, and returns the on-chain receipt), so API sellers can price per request with an invoice as the receipt. An MCP server (`examples/mcp-server.mjs`) lets an AI assistant create, pay and net invoices with a scoped agent key. |
| 7 | **Safety, trust and controls** | Least privilege everywhere: agents hold only their own key, bounded by spend limit + expiry + instant revoke + optional payee allowlist; netting counts agent spend by **gross** so cycles cannot launder a limit; every net debtor signs an EIP-712 consent for the exact set and a max debit; refunds are owner-only and bounded by what was paid; the contracts never hold funds (balance 0, proven in §C/§F/§G/§H). V3 adds **hierarchical delegation with chain-enforced budgets** (a sub-agent's payments debit every ancestor's gross `spent`; ancestor revoke kills the subtree) and a **guardian kill-switch** (revoke-only, cannot spend) — both proven live in §H. Proven, not claimed: 17/17 live attack transactions refused on-chain (v1, §F), **16/16 live v2 attack transactions refused** (forged/malleable consents, replay, gross-limit evasion, allowlist bypass, revoked agent, …; §G), 94 adversarial Foundry tests across both suites (64 v1 + 30 v2), fuzz + invariant campaigns. Full record: [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md). |

## Five-minute demo script

1. **Hook (20 s).** "Invoices for humans, rails for agents — and when agents
   invoice each other in a circle, only the difference moves. Nobody's money
   ever sits in our contract."
2. **Human flow (60 s).** Create an invoice, show the link + QR, pay it
   gasless from a fresh wallet, open the receipt page and the explorer tx.
3. **Agent flow (60 s).** Register an agent with a 2 tUSD8 limit, let it pay,
   try to make it pay a forged invoice id / over its limit — watch the named
   revert. Revoke it; the next attempt fails.
4. **Netting (60 s).** Three agents invoice each other in a cycle
   (A→B, B→C, C→A). One `settleNet` transaction: all three invoices Paid,
   zero tUSD8 moved. Then the asymmetric cycle: only the net moves.
   Compare the gas with paying each invoice separately (§G table).
5. **Attacks + evidence (60 s).** Open docs/ATTACK-TEST.md: 17 live attack
   transactions, each a failed tx in the explorer. Close on ONCHAIN-EVIDENCE:
   every number in this demo re-checks on-chain.
