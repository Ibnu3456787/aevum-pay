# Attack test — AevumPay under fire

Every claim in this document is reproducible. Three layers:

1. **On-chain (live testnet, 2 Dec 2026):** 17 attack transactions fired at the
   *deployed* AevumPay contract `0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13`
   on Aevum testnet. **17/17 refused** (mined with status 0), while 10/10
   honest setup transactions in the same run succeeded. The contract's tUSD8
   balance after the run: **0** (it never holds funds). Full machine-readable
   record: [`tools/testnet-attack-results.json`](../tools/testnet-attack-results.json);
   rerun with `node web/testnet-attack-suite.mjs`.
1b. **V4 live attack campaign (10 Dec 2026):** 215 attack transactions fired
   at the deployed AevumPayV4 `0x54f2eef29193f2d0d084e02961ca350fcd96a6a2` +
   AevumSubscriptions `0x0b28340fb62882cd0724620d4440d20ed2e18ea7` across 13
   categories (approval queue 41, confirmation-of-payee 39, core 26, agent
   rails 25, subscriptions 25, netting 22, batch 11, delegation 6, gasless 5,
   wiring 5, guardian 4, attestation 4, identity 2). **215/215 refused**
   (mined status 0, named error decoded by block−1 replay), **324/324 genuine
   controls succeeded**, both contracts' tUSD8 balances 0 after the run.
   Combined with V1 (17/17) and V2 (16/16): **248 live refusals**. Full
   record: [ONCHAIN-EVIDENCE.md](../ONCHAIN-EVIDENCE.md) §J +
   [`tools/v4-attack-results.json`](../tools/v4-attack-results.json);
   rerun with `node examples/v4-attack-campaign.mjs` (testnet only; needs
   the demo keys, simulates before broadcast, throws if any attack succeeds).
2. **Local adversarial suite (Foundry):** 56 dedicated attack tests + 7 fuzzers
   (10,000 runs each) + 4 stateful invariants over 128,000 handler calls, on
   top of the original 51 unit/fork tests. **116 tests total, 0 failures.**
   Rerun with `forge test` (see "How to reproduce" below).

## Why the agent cannot be turned into a thief

A spending cap alone says "you can lose at most this much". AevumPay's agent
path is stricter than a cap, because the agent has **no way to name a payee or
an amount**:

- The only thing an agent can pay is an **invoice a merchant already created
  on-chain** (`createInvoice` fixes creator, amount and due date in storage).
  `payAsAgent` takes an `invoiceId` — there is no recipient parameter, no
  amount parameter, nothing a prompt-injected agent can redirect.
- The amount is read from the invoice, checked exact, and the invoice flips to
  `Paid` before any token moves, so the same invoice can never be paid twice.
- On top of that sit the session rails: spend limit, expiry, instant revoke —
  all checked *before* token movement, with a named error per refusal.
- The gasless path is owner-signed EIP-3009 with the nonce bound to the
  invoice (`keccak256(contract, invoiceId)`), so a signature for one invoice
  cannot be replayed onto another, and the agent key alone can never produce
  a valid authorization.
- The contract holds no balances, so there is no honeypot: every payment is
  an atomic `transferFrom(payer → merchant)`.

So the worst a fully hijacked agent can do is pay real merchant invoices, at
their exact amounts, until its on-chain limit runs out — and the owner can
revoke it in one transaction, effective immediately, including for
authorizations signed before the revoke (attack #14 below).

## On-chain attacks (2 Dec 2026, Aevum testnet)

Each row is a real transaction against the deployed contract. Open any tx
link: status is *failed*, and the revert reason is the named error shown.

| # | Attack | Refused with | Tx |
| --- | --- | --- | --- |
| 1 | pay wrong amount +1 | `AmountMismatch` | [0x641bde9b…](https://explorer-test.qday.info/tx/0x641bde9b26fdf38caf88af6fa07511ca3b319e038ae0b5b656bc38557a03d2df) |
| 2 | pay zero amount | `AmountMismatch` | [0xfa439dba…](https://explorer-test.qday.info/tx/0xfa439dba8c2f7306d23d061683afe210f3c8aa4cfd2dc64e5648a042e8095cc4) |
| 3 | pay nonexistent invoice | `InvoiceNotFound` | [0x528d27b1…](https://explorer-test.qday.info/tx/0x528d27b1c7f23aebc69e0dc85731f2e42b36c011e155993c55810c17884e3be3) |
| 4 | pay already-paid invoice | `AlreadyPaid` | [0x71fbed2c…](https://explorer-test.qday.info/tx/0x71fbed2c6904f580f13054351daa186fc7977780c065df87d8fba3199c7bf45a) |
| 5 | payAsAgent impersonation by non-agent | `NotAgentOwner` | [0x72e2862f…](https://explorer-test.qday.info/tx/0x72e2862f80a63990d8b23c02f3f7c6b7778d0df38542b8265eb2edc72b5de21d) |
| 6 | agent pays over-limit invoice (2 > 1 limit) | `SpendLimitExceeded` | [0x045c2ecb…](https://explorer-test.qday.info/tx/0x045c2ecb6ef3deb67090eebbf9c6e97234d64f84e0218770e52a42929f1e744c) |
| 7 | refund unpaid invoice | `NotPaid` | [0x4f5f013e…](https://explorer-test.qday.info/tx/0x4f5f013e2f58b120ece9e90679a9133b502c6412a90ad4ff62060bb7e0243160) |
| 8 | cancel paid invoice | `InvoiceNotOpen` | [0xc41a6859…](https://explorer-test.qday.info/tx/0xc41a685916b08373e1d9abb91d13241de3ef0948ac656d258a1dff1af676990c) |
| 9 | gasless pay with garbage signature | `FiatTokenV2: invalid signature` | [0x8180448d…](https://explorer-test.qday.info/tx/0x8180448de5be7253ad15711b5f931f913ba30c4e7299530da33920098090bb44) |
| 10 | register duplicate agent name | `NameTaken` | [0xd464e2d2…](https://explorer-test.qday.info/tx/0xd464e2d2945ab7737f9e8b64a8d253a571b88edafd4e85a515afc495e4eb7717) |
| 11 | create zero-amount invoice | `ZeroAmount` | [0x44134051…](https://explorer-test.qday.info/tx/0x44134051ca89bc680d9a123ccb6e553405bc987a0d2bb35f58b90deaa2efe3c1) |
| 12 | register agent with past expiry | `InvalidExpiry` | [0xa820ca21…](https://explorer-test.qday.info/tx/0xa820ca21e478e22bf3ed72c9b50cee7f967a264fade273f24ef60b6d40fc6598) |
| 13 | revoked agent pays | `AgentIsRevoked` | [0x09880021…](https://explorer-test.qday.info/tx/0x0988002115ca1505ff777389a88771c3ac88e7137fd1406cc0b1bd96633cfe91) |
| 14 | gasless agent pay after revoke (pre-signed) | `AgentIsRevoked` | [0xe7855ec0…](https://explorer-test.qday.info/tx/0xe7855ec0c012f3d0a266bc15a707f34bb275e9b72caafee5c4af537cb6c8e52e) |
| 15 | pay cancelled invoice | `InvoiceNotOpen` | [0x9f5da133…](https://explorer-test.qday.info/tx/0x9f5da133759c3acfd219363eb3a934b99ee41f4a4572c4d5b9404b032f207bad) |
| 16 | double refund | `NotPaid` | [0xf472937e…](https://explorer-test.qday.info/tx/0xf472937ec38cd99d35158ab1a229b52df4dd156c216d6d365a40da40c48ee147) |
| 17 | pay refunded invoice | `InvoiceNotOpen` | [0xa3a37d2c…](https://explorer-test.qday.info/tx/0xa3a37d2cac96ed7a7ac85411c6b7340ccdc5f764bf79417876230531a116b0c6) |

Honest transactions in the same run (all succeeded — refusing everything
would be easy and useless):

| Step | Tx |
| --- | --- |
| fund agent gas 0.01 tQDAY | [0x42af41c9…](https://explorer-test.qday.info/tx/0x42af41c94f78900f9a0568ccec49e9ed6699a21599cb6982d731aace536d9b13) |
| createInvoice attack-suite honest pay | [0x852267e3…](https://explorer-test.qday.info/tx/0x852267e3ea06092139427212a235b33c0c0810e6374d3e224eeeff056e00a3e5) |
| createInvoice attack-suite target | [0xb1ed7e33…](https://explorer-test.qday.info/tx/0xb1ed7e33a0ee6578263ae54ce8ba97b620bd897652b5778d2f2dd855c65353ef) |
| createInvoice attack-suite over-limit | [0xaa387993…](https://explorer-test.qday.info/tx/0xaa387993fdf482ba1dce27fca1300eeb28c9b6a709c931e72d24f33961bd9527) |
| approve tUSD8 | [0xd1d94c32…](https://explorer-test.qday.info/tx/0xd1d94c32636d29401e05faa125daeada9c795db25148e23c48dfc2b1b7df61e3) |
| pay id1 (honest) | [0x1a3ff514…](https://explorer-test.qday.info/tx/0x1a3ff514a5c28b6c57ce6b79a0402706443f814eb9c7d808f00cb5159515d1bf) |
| registerAgent limit 1 tUSD8 | [0x746f4ac2…](https://explorer-test.qday.info/tx/0x746f4ac272dfadcbbea2ec37fefd0d673984fada4b5934c9935d521a8c439b68) |
| revokeAgent | [0x8632ef01…](https://explorer-test.qday.info/tx/0x8632ef01f90a82bed9e3a316272350a1e43de39f130afe68167148aab92998b0) |
| cancel id2 | [0x53013823…](https://explorer-test.qday.info/tx/0x53013823f991d0d43950406a708b353b404644fab3680d4ec3fbf19337846838) |
| refund id1 | [0x5b085a56…](https://explorer-test.qday.info/tx/0x5b085a564c5d3859848aae6f56b72e3147a63526b74b81234fb026e2f5b1c628) |

## Local adversarial suite

`contracts/test/AttackSuite.t.sol` — 56 attack tests in seven categories,
plus honest-path counterparts so the suite proves the doors still open for
the right keys:

| Category | Attacks covered |
| --- | --- |
| A. Invoice & amount tampering | nonexistent id, zero / `uint256.max` amounts, paying refunded / cancelled / expired invoices, insufficient balance, second buyer on a paid invoice, merchant self-pay (creates no money), id uniqueness across creators |
| B. EIP-3009 signature attacks | forged key, not-yet-valid window, signature addressed to the attacker, relayer extends `validBefore`, relayer swaps payer, replay after refund, signature for another merchant's invoice, garbage `v/r/s`, **malleable signature** (`s → n−s`), valid signature on expired invoice (not consumed), **cross-contract replay** |
| C. Rogue / hijacked agent | over-limit by 1 unit, exact-limit boundary, impersonation, spending through another owner's agent slot, expired agent (both paths), cancelled / paid / nonexistent invoices, owner allowance pulled to 0, owner balance drained, agent claims owner as agent address, **hijacked-agent damage capped exactly at the limit**, fund-redirection attempt, two-agent independence, re-registration with a lower limit, name reuse after revoke |
| D. Gasless agent attacks | agent key signs instead of owner, signature bound to wrong invoice/amount, over-limit after partial spend, replay counts once |
| E. Refund / cancel abuse | refund by agent, refund of cancelled / expired invoices, refund without approval or balance (status stays Paid), cancel after refund, cancel by agent, cancel-then-refund |
| F. Registry abuse | past expiry, other owner registers active agent, name squatting, double revoke, revoke by other owner, contract-as-agent cannot be invoked, `uint256.max` limit still bounded by ERC-20 allowance |
| G. Reentrancy | malicious ERC-20 re-enters `pay` and `refund` during `transferFrom` — inner call fails, funds move exactly once |

Fuzzers (7, at 10,000 runs each): exact-amount pay, wrong-amount always
reverts, agent spend never exceeds limit under random invoice sequences,
random signer can never pay gasless, pay-at-due-date boundary, random caller
can never refund or cancel.

Invariants (`contracts/test/Invariant.t.sol`, 256 runs × 500 calls =
128,000 handler calls): agent `spent` ≤ `spendLimit`; contract token balance
always 0; merchant balance always equals ghost `paid − refunded`; a paid
invoice's payer and amount never change.

## How to reproduce

```bash
cd contracts
forge test --no-match-path 'test/fork/*'          # 177 tests: v1 + v2 unit, attack suites, invariants
forge test --match-path 'test/fork/*' --fork-url aevum   # 11 fork tests vs real tUSD8
FOUNDRY_FUZZ_RUNS=10000 forge test --match-test testFuzz # fuzzers at 10k runs
cd .. && node web/testnet-attack-suite.mjs        # v1 live testnet attacks (needs deployer key)
AEVUMPAY_V2=0xea545EB6131951670C311D16B4E08BEf52D86575 node examples/v2-testnet-evidence.mjs  # v2 flows + 16 live attacks
node examples/v4-attack-campaign.mjs              # v4 live campaign: 215 attacks + genuine controls (needs demo keys)
node examples/gen-section-j.mjs                   # regenerate §J evidence from the campaign record
```

Test totals at this revision: **188 passing, 0 failing** — v1 116 (45 unit +
64 attack suite incl. 6 fuzzers + 1 invariant campaign with 4 invariants + 6
fork) + v2 72 (36 unit + 30 attack suite + 1 invariant campaign with 4
invariants + 5 fork; mesh-conservation fuzzer verified at 10,000 runs).

## V2 attack surface (3 Dec 2026)

`AttackSuiteV2.t.sol` (30 tests) covers the netting consent model end to end:
forged, wrong-setHash, expired, and over-`maxDebit` consents; consent replay
(same set and different set); swapped debtor consents; high-s malleable
signatures; a non-ERC-1271 contract debtor and a bad-magic smart wallet;
duplicate, cancelled, paid, and expired set members; insufficient
allowance/balance atomicity (asserted: no invoice became Paid); gross-limit
cycle evasion (a zero-net cycle still charges the agent's limit in full);
revoked-agent netting; allowlist bypass on every agent path; a reentrant
token on `settleNet` and `payBatch`; and a 33-invoice oversized set. The
mesh fuzzer (2–6 parties, random sets, 10,000 runs) proves conservation:
each party's balance delta equals its previewed net and the contract never
holds funds. Live: 16/16 broadcast attack transactions refused on-chain
([ONCHAIN-EVIDENCE.md](../ONCHAIN-EVIDENCE.md) §G).

## V4 attack surface (5 Dec 2026)

`AevumPayV4.t.sol` (49 tests, incl. `test_attack_*`) covers the three new
surfaces end to end, each asserting the named revert:

- **Approval queue:** direct/batch/gasless/netting payments above the
  auto-approve limit; approve by stranger, guardian, or the agent itself;
  double approve; approve after reject/cancel/revoke/paid-elsewhere/
  invoice-cancelled/allowlist-removed; expired requests; duplicate pending
  requests; requests for nonexistent, paid, or over-chain-limit invoices;
  sub-agent requests (only the root owner approves; chain debit on
  approval).
- **CoP skeletons:** 14 lookalike spellings of a registered name
  (case, separators, `0/o`, `1/l`, `3/e`, `5/s`, `8/b`, `@/a`, `$/s`
  folds) all refused; invalid-character and oversized names; early
  `executeNameChange`; execution after the target skeleton was grabbed
  during the timelock (re-checked, refused); change-to-taken-skeleton.
- **Subscriptions:** early/double collect; collect after cancel,
  deactivation, completion, allowance exhaustion, or agent revoke;
  subscribe to nonexistent/deactivated plans; agent collect above the
  auto-approve limit; gated-hook calls (`createInvoiceFor`,
  `collectInvoicePayment[AsAgent]`) from any non-subscriptions caller;
  identity binding by non-owners.

Test totals at this revision: **255 passing, 0 failing** — v1 116 + v2 72
+ v3 18 + v4 49 forge tests, plus 11 fork tests against the real tUSD8.
Live V4 evidence is the honest-flow record in
[ONCHAIN-EVIDENCE.md](../ONCHAIN-EVIDENCE.md) §I (queue approve/reject,
sub-agent chain debit, subscriptions, CoP registration + timelocked
change). A scripted live V4 attack campaign
(`examples/v4-attack-campaign.mjs`, 220+ mined attack transactions with
genuine controls, same method as §F/§G) is prepared in-repo; it was not
run to completion in the 5 Dec pass, so no live V4 attack count is
claimed — the §F/§G live refusals (17/17 + 16/16) remain the mined-attack
evidence.
