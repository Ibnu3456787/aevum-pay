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

[https://aevum-jmjprdj90-james-projects-319fda44.vercel.app](https://aevum-jmjprdj90-james-projects-319fda44.vercel.app)
— the full app on Vercel, connected to the deployed AevumPay contract on
the Aevum testnet. Try every flow in the browser, no local setup needed:
create an invoice, pay it (standard or gasless), register an agent, check
the dashboard and receipts. Testnet only — get tQDAY + tUSD8 from the QDay
Discord faucet first.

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
[ONCHAIN-EVIDENCE.md](ONCHAIN-EVIDENCE.md) §F.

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
  per agent.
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

Checked 30 Nov 2026, updated 2 Dec 2026 (PayWarden added) against the public
pages/repos of the other builds (builds stay open until 11 Dec, so this
table can move).

|  | Aevum Pay | PayWarden | Brake | Lamplight Escrow | AutoTasker Hub | x402-aevum | SurePay |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Focus | invoices + agents | AI payroll | payroll stop-payment | escrow | x402 data sales | HTTP-402 gate | payee-verified invoices |
| Live public demo | ✅ https://aevum-jmjprdj90-james-projects-319fda44.vercel.app | ✅ paywarden.me | ✅ app.brake.edycu.dev | — (video only) | ✅ Vercel + tunnel | — | not found |
| Contract deployed | ✅ + verified | ✅ | ✅ | ✅ | ✅ (2 contracts) | — (blocked on gas) | ✅ (2 contracts, 30 Nov) |
| Invoices + receipts | ✅ link + QR + receipt page | payslip NFT (payroll) | — | — | — | — | ✅ (claimed) |
| Agent payments with spend limit + revoke | ✅ | propose-only + owner signs | veto-only (cancel) | escrow release | per-request x402 | — | unknown |
| Gasless EIP-3009 | ✅ human + agent | — | — | — | ✅ (x402 settle) | ✅ (not live) | unknown |
| Adversarial proof | ✅ 17/17 live attack txs refused + 56 attack tests + fuzz 10k + invariants | ✅ 71/71 attack txs refused + 138 tests | ✅ injection suite | E2E claimed | — | — | not found |
| Demo video | ✅ 2:03, real testnet UI | not found | ✅ 3:00 YouTube | ✅ | unknown | unknown | not found |
| On-chain evidence doc | ✅ §A–F + ATTACK-TEST | ✅ ATTACK-TEST + security review | ✅ tx hashes in writeup | ✅ E2E claimed | ✅ ONCHAIN-EVIDENCE | — | not found |

Brake's idea is genuinely different and good — the agent gets the *cancel*,
not a key that can pay (EIP-3009 `cancelAuthorization`), with a measured
injection suite. PayWarden makes the strongest payroll case in the field:
workers sign their own pay lines, so an injected line is impossible rather
than capped. Aevum Pay answers the same question for invoices — the merchant
fixes the invoice terms on-chain, so an agent (hijacked or prompt-injected)
cannot invent a payee or an amount; it can only settle real invoices at
their exact amounts, inside its session rails. The attack evidence for that
claim is in [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md) — see below.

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
- **Proven, not claimed.** 17/17 live attack transactions refused on-chain
  (2 Dec 2026), 56 adversarial Foundry tests, 7 fuzzers at 10,000 runs and
  4 stateful invariants over 128,000 calls — including malleable-signature,
  cross-contract replay and reentrant-token attacks. Full record:
  [docs/ATTACK-TEST.md](docs/ATTACK-TEST.md).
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
├── contracts/          # AevumPay.sol + Foundry tests
│   ├── src/AevumPay.sol
│   ├── src/mocks/MockUSD8.sol   # local tUSD8 stand-in (test only)
│   ├── test/AevumPay.t.sol      # unit tests
│   ├── test/AttackSuite.t.sol   # 56 adversarial tests + 6 fuzzers
│   ├── test/Invariant.t.sol     # stateful invariants (128k handler calls)
│   ├── test/fork/AevumFork.t.sol# fork tests vs real tUSD8
│   └── script/Deploy.s.sol     # deploy script (broadcast 30 Nov 2026)
├── tools/check-shanghai.mjs    # Shanghai opcode check
├── tools/gen-abi.py            # regenerate web/src/lib/aevumPayAbi.ts
├── web/                # Next.js 16 frontend + relayer
│   ├── src/app/        # landing, dashboard, invoices, pay, agents, activity, receipts, docs
│   ├── src/lib/aevumPayAbi.ts  # ABI generated from contracts/out (do not hand-edit)
│   ├── e2e-local.mjs   # 10-flow E2E vs local anvil + MockUSD8
│   └── e2e-evidence.mjs# collect tx hashes + gas from the E2E chain
├── ONCHAIN-EVIDENCE.md # deploy proof + E2E tx hashes + gas numbers (§A–F)
├── examples/           # agent-pay.ts (separate worker)
└── docs/               # ATTACK-TEST.md — adversarial proof (live + local)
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
