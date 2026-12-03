# Non-custodial invoice netting — how `settleNet` works and why it is safe

AevumPayV2 settles a whole set of invoices in **one atomic transaction**,
moving only each party's **net** amount. If A owes B 10, B owes C 10 and
C owes A 10, all three invoices become Paid and **zero tUSD8 moves**. If
A owes B 10 and B owes A 4, exactly 6 moves, once.

The contract's tUSD8 balance is **0 before and after** every settlement.
There is no collateral deposit, no internal ledger of user balances, and
no epoch during which a seller holds a promise instead of money: either
every invoice in the set is Paid and every net transfer lands, or the
whole transaction reverts and nothing changes.

Live proof (tx hashes, gas, attack set): [ONCHAIN-EVIDENCE.md](../ONCHAIN-EVIDENCE.md) §G.
Measured 3 Dec 2026: a 3-party cycle settled with 0 tUSD8 moved; a 10-epoch
6-actor swarm settled 80 payments (0.80 gross → 0.10 moved); the full
evidence run netted 90 payments (1.83 → 0.43, 76.5% never moved) with the
contract balance at 0 throughout; `payBatch` measured 36.0% cheaper than
individual pays; 16/16 live attack transactions against the netting surface
were refused on-chain. A same-day scale run (20 actors, 25 epochs) netted
800 further payments in 100 settlements (1.90 → 0.501); chain-wide totals
at block 4,745,451: **129 settlements, 903 payments, 6.29 → 1.531 tUSD8
(75.7% never moved)**, verified by two independent event reads.

## The two settlement shapes

| Shape | Function | Who consents | What moves |
| --- | --- | --- | --- |
| Batch | `payBatch(invoiceIds)` / `payBatchAsAgent(...)` | The payer (or their registered agent) | Each invoice's exact amount, in one transaction |
| Netting | `settleNet(invoiceIds, payers, consents, signatures)` | Every net debtor signs an EIP-712 consent | Only net amounts, debtor → creditor directly |
| Agent netting | `settleNetAsAgent(..., agentAddress, ...)` | The agent's rails (limit / expiry / revoke / allowlist) for its owner's entries; consent signatures for other debtors | Only net amounts |

`previewNet(invoiceIds, payers)` returns the parties, their net positions,
the gross total and the amount that would actually move, so any client can
show the settlement before anyone signs.

## Consent: a signature over the exact set

A net debtor never trusts the submitter. Each debtor signs

```
NetConsent(bytes32 setHash, uint256 maxDebit, uint256 expiry)
```

where `setHash = keccak256(abi.encode(invoiceIds, payers))` binds the
signature to the exact ordered invoice set and payer assignment. The
contract recomputes the set hash, checks `maxDebit` covers the computed
debit, checks the expiry, and verifies the signature with OpenZeppelin
`SignatureChecker` — so the debtor can be an EOA **or any ERC-1271 smart
account** (a multisig, a Kernel account, or an ML-DSA post-quantum
account when QDay's Phase 2 lands; no contract change needed).

A consent cannot be replayed into a second settlement: the first
settlement flips every invoice to Paid, and a Paid invoice can never
enter another set.

Debtors also need a tUSD8 allowance to the contract covering their net
debit (the same allowance model as `pay`). If any debtor's allowance or
balance is short, the settlement reverts atomically — no invoice is left
half-paid.

## Agents inside netting: gross accounting

When an agent's owner is a payer in a netting set (`settleNetAsAgent`),
the agent's `spent` increases by the **gross** sum of its invoices, not
by the owner's net debit. Cycles therefore cannot launder a spend limit:
an agent with 1 tUSD8 of limit left cannot settle a 100 tUSD8 invoice
just because 99 tUSD8 flows back in the same set. The owner's net debit
needs no consent signature — the registration (limit + expiry + revoke +
optional payee allowlist) is the standing consent, checked per invoice
before any token moves, exactly as in `payAsAgent`.

## Why netting without custody matters

Clearing-house designs for agent payments typically pool collateral in
the contract and keep an internal balance ledger: sellers accept
off-chain vouchers and wait for the next epoch, trusting the operator's
solvency check in between. That buys throughput, but it creates a
honeypot (the pooled balance), a settlement window (voucher ≠ money),
and an insolvency mode (a batch that must exclude a payer).

Invoice netting keeps the throughput win where invoices are concerned —
one transaction, net-only movement — with none of those costs:

- **No honeypot:** the contract holds 0 tUSD8 at rest (invariant-tested).
- **No settlement window:** Paid means paid, in the same transaction.
- **No operator:** anyone can submit a settlement; the contract recomputes
  every net and verifies every consent itself.
- **Receipts stay invoices:** each settled invoice keeps its own `Paid`
  event, payer record and receipt page — accounting does not collapse
  into a single net transfer with no paper trail.

## Honest limits

- **Netting needs cycles to save value.** If every invoice points at one
  merchant, `settleNet` still settles in one transaction, but the net
  moved equals the gross. `payBatch` is the right tool there (it saves
  the per-transaction overhead either way).
- **Set size is capped at 32 invoices** so settlement stays well inside
  Aevum's block gas limit; larger books settle in several sets.
- **Debtors must sign and approve.** Netting is a cooperative settlement:
  a debtor who refuses to sign simply is not in the set, and their
  invoices remain payable individually.
- **Allowances are standing consent.** A debtor's ERC-20 allowance to
  the contract is bounded by the consent's `maxDebit` per settlement,
  but owners should still size allowances to their agent limits, as with
  `payAsAgent`.

## Post-quantum attestation anchor

`anchorAttestation(invoiceId, hash)` lets a merchant anchor the hash of
a post-quantum signature over the invoice terms to the invoice itself,
once, immutably. `examples/pq-attest.mjs` produces a real NIST FIPS 204
ML-DSA-65 signature (via `@noble/post-quantum`) over the canonical
invoice terms and prints the hash to anchor; anyone can re-verify the
signature off-chain against the anchored hash. The anchor is evidence,
not a payment gate: payments stay EIP-3009 today, and the ERC-1271
consent path above is the migration route for PQ-authorized settlement.
