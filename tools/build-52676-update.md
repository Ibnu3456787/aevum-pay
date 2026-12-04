# Build 52676 update — paste-ready text for DoraHacks (browser, Env 2)

Update the Build description with the block below (replace the V2-only
headline numbers; keep the rest of the existing description). Fill the
EPOCH_* placeholders from tools/v3-epoch-results.json totals after the
epoch run + independent verification (examples/v3-verify-epoch.mjs).

---

## Aevum Pay V3 upgrade (4 Dec 2026) — live on Aevum testnet

**12,288 payments netted live in one epoch run** — 12,288 payments
settled in 96 on-chain settlements (128 invoices per
settlement), 24.578 tUSD8 gross → 1.633 tUSD8 actually moved
(93.4% never moved). Every settlement is a real testnet
transaction; receipts are committed in the repo
(`tools/v3-epoch-results.json`) and independently re-verifiable from
`NetSettled` events (`examples/v3-verify-epoch.mjs`). Combined with V2
(903 payments / 129 settlements), Aevum Pay has netted
13,191 payments live on testnet with the contract holding
**0 tUSD8 at all times** — non-custodial by construction, no collateral
ledger, no operator.

**AevumPayV3** `0x72dd648737ded62a2bd101d4d4df9eb74319a3b4` (deploy tx
`0xff0cf2594fe5cc136331f0f6d896fe97f9d97ea70c26b7a2353933639c9355a0`,
block 4,863,145) adds:
- **Batch invoice creation** — 128 invoices per transaction
- **128-invoice netting sets** (V2: 32), ~9.5M gas per full set
- **Hierarchical sub-agent delegation** — sub-agents get scoped sub-budgets;
  every sub payment debits the gross budget of every ancestor, so a sub can
  never outspend its parent; revoking any ancestor kills the subtree
- **Guardian kill-switch** — a guardian can revoke an agent instantly but
  can never spend or change limits

Both proven live on testnet: sub-agent paid an invoice with chain debiting
(tx `0xc71d15df…`), guardian revoked the parent (tx `0xac030943…`) and the
sub's next payment reverted.

**Developer surface**
- SDK `@aevum-pay/sdk` (TypeScript, viem): typed V2+V3 client, runnable
  merchant/agent/netting examples against testnet — `packages/sdk`
- Docs: https://aevum-pay.vercel.app/docs (protocol, SDK, merchant, agent,
  MCP, security, testnet reference)
- Netting dashboard with live epoch stats: https://aevum-pay.vercel.app/netting
- MCP server + x402 routes (unchanged from V2)

**Tests:** 206/206 Foundry tests passing (v1 116 + v2 72 + v3 18),
including 94 adversarial tests, fuzzers at 10,000 runs, invariant
campaigns over 128,000 calls, and fork tests against real tUSD8.
33 live attack transactions refused on-chain across v1+v2.

Evidence: ONCHAIN-EVIDENCE.md §H · JUDGING.md · repo
https://github.com/Ibnu3456787/aevum-pay

---

## Parent checklist
1. Push repo to GitHub (master: commits 1f23766 docs, 13c2ae7 V3, e3a3e2e SDK,
   12bfb97 SDK-V3, e4e8994 docs-V3, + final evidence commit).
2. Vercel: connector not connected in this VM — check whether the GitHub
   push auto-deploys https://aevum-pay.vercel.app (docs + netting stats);
   if not, connect Vercel and deploy `web/`.
3. Verify V3 source on explorer via browser UI (API POST blocked by
   Cloudflare 403 from VM): address 0x72dd648737ded62a2bd101d4d4df9eb74319a3b4,
   solc v0.8.24+commit.e11b9ed9, optimizer 200, evm shanghai, constructor
   args 0x000000000000000000000000456569838f1d43009a91eba4263147afd7233483;
   flattened source at /tmp/AevumPayV3.flat.sol (regenerate:
   `cd contracts && forge flatten src/AevumPayV3.sol`).
4. Paste the Build update above into Build 52676 (DoraHacks, Env 2).
5. Optional: npm publish @aevum-pay/sdk if Habib creates an npm account
   (no token in VM; package is publish-ready, `npm publish` from packages/sdk).
