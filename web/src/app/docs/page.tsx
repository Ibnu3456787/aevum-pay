import { addressUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import {
  combinedPayments,
  combinedSettlements,
  epochNetMovedTusd8,
  epochPayments,
  epochSettlements,
  hasEpochStats,
  subscriptionsAddress,
  v2AsOfBlock,
  v2GrossTusd8,
  v2NetMovedTusd8,
  v2Payments,
  v2SavedPct,
  v2Settlements,
  v3Address,
  v4Address,
  v4EpochNetMovedTusd8,
  v4EpochPayments,
  v4EpochSettlements,
} from "@/lib/stats";

const V1 = "0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13";
const V2 = "0xea545EB6131951670C311D16B4E08BEf52D86575";
const V4 = "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483";

const TOC: Array<[string, string]> = [
  ["try-it", "Try it in 2 minutes"],
  ["overview", "Protocol overview"],
  ["sdk", "SDK"],
  ["merchant", "Merchant guide"],
  ["agents", "Agent guide"],
  ["mcp", "MCP server"],
  ["relayer", "The relayer (gasless mode)"],
  ["security", "Security"],
  ["testnet", "Testnet reference"],
  ["compare", "How it compares"],
  ["faq", "FAQ"],
];

export default function DocsPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">How Aevum Pay works</p>
          <h1>Docs</h1>
          <p className="lede">
            Stablecoin invoice payments for humans and AI agents on the QDay Aevum testnet — non-custodial by
            construction: the contract never holds funds, and when invoices form a cycle, only the difference moves.
          </p>
        </div>
        <div className="score">
          <span className="score-num">{v2SavedPct.toFixed(1)}%</span>
          <span className="fine">
            of gross never moved across {v2Settlements} live netting settlements ({v2Payments} payments, verified at
            block {v2AsOfBlock.toLocaleString("en-US")})
          </span>
        </div>
      </div>

      <div className="docs-body" style={{ maxWidth: 780 }}>
        <nav className="card" aria-label="Docs sections">
          <h2 className="section-title">Contents</h2>
          <ul>
            {TOC.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`}>{label}</a>
              </li>
            ))}
          </ul>
          <p className="fine" style={{ marginTop: 10 }}>
            Every number on this page is re-checkable: tx hashes, blocks and test names live in{" "}
            <code>ONCHAIN-EVIDENCE.md</code>, <code>docs/NETTING.md</code> and <code>docs/ATTACK-TEST.md</code> in the
            repo.
          </p>
        </nav>

        <section id="try-it">
          <h2>Try it in 2 minutes</h2>
          <ol>
            <li>
              Get test tokens: claim tQDAY + tUSD8 from the QDay faucet (Discord <code>/faucet</code> or{" "}
              <a href="https://faucet.qday.info/en" target="_blank" rel="noreferrer">faucet.qday.info</a>).
            </li>
            <li>
              Connect your wallet (header, top right) and switch to <strong>Aevum testnet</strong> (chain 44005).
            </li>
            <li>
              <Link href="/invoices/new">Create an invoice</Link> — amount, memo, optional due date — and copy the payment link.
            </li>
            <li>Open the link in another wallet (or incognito) and pay — gasless with one signature, or standard approve + pay.</li>
            <li>
              Open the receipt: it reads the chain and links to the explorer. See every payment on <Link href="/activity">Activity</Link>,
              and net a set of invoices on <Link href="/netting">Netting</Link>.
            </li>
          </ol>
        </section>

        <section id="overview">
          <h2>Protocol overview</h2>
          <p>
            Aevum Pay is one contract family on Aevum testnet. <code>AevumPay</code> (v1) covers invoices, exact-amount
            payments, gasless EIP-3009 pays, an AI-agent registry with spend rails, refunds and cancels.{" "}
            <code>AevumPayV2</code> keeps every v1 function with identical semantics and adds non-custodial multilateral
            netting, batch pays, agent payee allowlists, merchant names (confirmation of payee) and post-quantum
            attestation anchors. <code>AevumPayV3</code> (live since 4 Dec 2026) keeps the whole V2 surface and adds
            batch invoice creation (<code>createInvoicesBatch</code>, 128 per tx), 128-invoice netting sets,
            hierarchical sub-agent delegation and a guardian kill-switch — see the testnet reference for its address.
          </p>

          <h3>Non-custodial design: the contract never holds funds</h3>
          <p>
            There is no escrow, no collateral pool and no internal balance ledger. Every payment is a single atomic{" "}
            <code>transferFrom(payer → merchant)</code> for exactly the invoice amount: the invoice flips to{" "}
            <code>Paid</code> before any token moves, so it can never be paid twice, and the contract&apos;s tUSD8
            balance is 0 before and after every call (invariant-tested, and 0 after every live run below). A seller is
            never left holding a promise instead of money, and there is no pooled balance to drain. Refunds work the
            same way in reverse — the creator approves the contract and the exact amount moves creator → payer; the
            contract still holds nothing in between.
          </p>

          <h3>Netting math: gross vs netMoved</h3>
          <p>
            <code>settleNet</code> settles a whole set of invoices in one atomic transaction, moving only each
            party&apos;s net amount. For a set with designated payers, the contract computes every party&apos;s net
            position (<em>credits − debits</em> across the set; the nets sum to zero). <strong>Gross</strong> is the
            sum of all invoice amounts; <strong>netMoved</strong> is the sum of the positive nets — the total token
            amount that actually transfers, debtor → creditor directly. The difference never moves:
          </p>
          <ul>
            <li>A owes B 10, B owes C 10, C owes A 10 → all three invoices become Paid and <strong>0 tUSD8 moves</strong>.</li>
            <li>A owes B 10 and B owes A 4 → exactly <strong>6 moves</strong>, once (gross 14, netMoved 6).</li>
            <li>
              If every invoice points at one merchant, netMoved equals gross — netting still settles in one
              transaction, but <code>payBatch</code> is the cheaper tool there. Netting saves value when invoices
              form cycles.
            </li>
          </ul>
          <p>
            <code>previewNet(invoiceIds, payers)</code> returns the parties, their net positions, the gross total and
            netMoved before anyone signs — what previews is what settles. Either every invoice in the set is Paid and
            every net transfer lands, or the whole transaction reverts and nothing changes; each settled invoice keeps
            its own <code>Paid</code> event, payer record and receipt page. V2 sets are capped at 32 invoices; V3
            raises the cap to 128 invoices per settlement (measured ~9.5M gas per 128-set, well inside
            Aevum&apos;s block gas limit). Measured
            live on testnet: {v2Settlements} settlements netting {v2Payments} payments, {v2GrossTusd8} tUSD8 gross →{" "}
            {v2NetMovedTusd8} moved ({v2SavedPct.toFixed(1)}% never moved), verified by two independent event reads at
            block {v2AsOfBlock.toLocaleString("en-US")}; <code>payBatch</code> measured 36.0% cheaper than individual
            pays (354,996 vs 547,835 gas for five pays). See the <Link href="/netting">Netting page</Link> for the live
            settlement list.
            {hasEpochStats && (
              <>
                {" "}The V3 epoch run added {epochPayments} payments across {epochSettlements} settlements
                {epochNetMovedTusd8 ? `, with ${epochNetMovedTusd8} tUSD8 actually moved` : ""}; the V4 epoch run
                added {v4EpochPayments} payments across {v4EpochSettlements} settlements
                {v4EpochNetMovedTusd8 ? `, with ${v4EpochNetMovedTusd8} tUSD8 actually moved` : ""} —{" "}
                {combinedPayments} payments netted live across V2+V3+V4 in {combinedSettlements} settlements.
              </>
            )}
          </p>

          <h3>Consent model: EIP-712 capped debits</h3>
          <p>
            A net debtor never trusts the submitter. Each debtor signs an EIP-712 consent over the exact set:
          </p>
          <pre className="code"><code>{`NetConsent(bytes32 setHash, uint256 maxDebit, uint256 expiry)
// setHash = keccak256(abi.encode(invoiceIds, payers))
// EIP-712 domain: name "AevumPayV2", version "1", chainId 44005,
// verifyingContract = AevumPayV2`}</code></pre>
          <p>
            The contract recomputes the set hash, checks <code>maxDebit</code> covers the computed debit, checks the
            expiry, and verifies the signature with OpenZeppelin <code>SignatureChecker</code> — so a debtor can be an
            EOA or any ERC-1271 smart account (a multisig today, an ML-DSA post-quantum account when QDay&apos;s
            Phase 2 lands, with no contract change). A consent cannot be replayed: the first settlement flips every
            invoice to Paid, and a Paid invoice can never enter another set. Debtors also need a tUSD8 allowance
            covering their net debit; if any debtor&apos;s allowance or balance is short, the settlement reverts
            atomically — no invoice is left half-paid. Netting is cooperative: a debtor who refuses to sign simply is
            not in the set, and their invoices remain payable individually.
          </p>
          <p>
            Agents inside netting are accounted <strong>gross</strong>, never net: when an agent&apos;s owner is a
            payer in a <code>settleNetAsAgent</code> set, the agent&apos;s <code>spent</code> increases by the full
            sum of its invoices, so a cycle cannot launder a spend limit (an agent with 1 tUSD8 of limit left cannot
            settle a 100 tUSD8 invoice just because 99 flows back in the same set). The owner&apos;s net debit needs
            no consent signature — the registration (limit + expiry + revoke + optional payee allowlist) is the
            standing consent, checked per invoice before any token moves.
          </p>
        </section>

        <section id="sdk">
          <h2>SDK</h2>
          <p>
            The TypeScript SDK (<code>@aevum-pay/sdk</code>, in <code>packages/sdk</code>) wraps the V2 contract in a
            typed viem client. Every write simulates with <code>eth_call</code> first — a reverting call throws the
            decoded contract error and is never broadcast — then sends a legacy transaction with a floored gas limit
            (Aevum&apos;s <code>eth_estimateGas</code> underestimates) and waits for the receipt. Approvals the client
            sends are always for the exact amount needed, never unlimited. Amounts are tUSD8 base units (
            <code>bigint</code>, 6 decimals); the <code>tusd8()</code> helper converts decimal strings.
          </p>
          <p>
            <strong>Install:</strong> the package ships in the repo (npm publish pending) — install it from the
            repo workspace (<code>pnpm install</code> at the repo root, then depend on{" "}
            <code>&quot;@aevum-pay/sdk&quot;: &quot;workspace:*&quot;</code>), or call the contract directly with
            viem using the ABIs in <code>packages/sdk/src/abi.ts</code> and the worked examples in{" "}
            <code>examples/</code>. Construct the client with <code>AEVUM_PAY_V3_ADDRESS</code> to target V3
            (batch creation, sub-agents, guardian); the default target is V2.
          </p>
          <pre className="code"><code>{`import { createAevumPayClient, tusd8, expiryIn } from "@aevum-pay/sdk";
import { privateKeyToAccount } from "viem/accounts";

// Defaults: Aevum testnet (44005), AevumPayV2, tUSD8. Omit account for
// read-only calls (previewNet, invoiceOf, statusOf, ...).
const aevum = createAevumPayClient({ account: privateKeyToAccount(KEY) });
// Browser apps: pass { walletClient } instead of account.`}</code></pre>

          <h3>Merchant: create and get paid</h3>
          <pre className="code"><code>{`const { invoiceId, hash } = await aevum.createInvoice({
  amount: tusd8("25.00"),       // base units; exact-amount enforced on-chain
  memo: "Design retainer #3",
  dueAt: expiryIn(7 * 24 * 3600), // unix seconds; omit / 0n = no expiry
});
// Share the payment link /pay/<invoiceId> (link + QR in the app) —
// the buyer pays exactly 25.00, once.

const invoice = await aevum.invoiceOf(invoiceId); // creator, amount, status...
await aevum.refund(invoiceId);       // creator only, Paid only, once
await aevum.cancelInvoice(invoiceId); // creator only, Open only
await aevum.registerName("my-shop");  // confirmation-of-payee name`}</code></pre>

          <h3>Payer: pay an invoice</h3>
          <pre className="code"><code>{`// Standard: reads the exact amount on-chain, approves exactly that
// amount if the allowance is short, then pay(invoiceId, amount).
const { hash, approval } = await aevum.pay(invoiceId);

// Gasless: sign an EIP-3009 authorization (nonce bound to this invoice),
// then hand it to the relayer (POST /api/relay) — or any submitter can
// call payWithAuthorization; the buyer needs no gas.
const auth = await aevum.signPaymentAuthorization({ invoiceId });
await relayer.payWithAuthorization(invoiceId, auth);`}</code></pre>

          <h3>Agent owner: register rails, pay as agent</h3>
          <pre className="code"><code>{`await aevum.registerAgent({
  name: "billing-bot",          // unique among active agents
  agent: agentAccount.address,  // the agent's own key — never the owner's
  spendLimit: tusd8("10.00"),   // hard on-chain cap
  expiry: expiryIn(30 * 24 * 3600),
});
await aevum.ensureAllowance(tusd8("10.00")); // owner allowance bounds every pull

// Pay with a client whose account IS the agent. payAsAgent takes only an
// invoiceId — no payee or amount parameter to redirect. Limit / expiry /
// revoke / allowlist are checked on-chain before any token moves.
const agentClient = aevum.withAccount(agentAccount);
await agentClient.payAsAgent(invoiceId);

await aevum.revokeAgent(agentAccount.address); // instant; kills pre-signed gasless too`}</code></pre>

          <h3>Netting: preview, consent, settle</h3>
          <pre className="code"><code>{`const preview = await aevum.previewNet(invoiceIds, payers);
// -> { parties, nets, gross, netMoved, setHash, debtors, creditors }

// One call: sign every debtor's capped consent, approve each exact
// debit, settle. signers maps each net debtor to its account.
await aevum.settleNetWithSigners({ invoiceIds, payers, signers });

// Or step by step — each debtor signs a capped EIP-712 consent:
const consent = await aevum.signNetConsent({
  setHash: preview.setHash,
  maxDebit: preview.debtors[0].debit, // cap on MY net debit (bigint)
});
await aevum.settleNet({ invoiceIds, payers, consents: [consent, ...] });

// Agent-funded: the agent owner's entries need no consent signature
// (rails apply, gross-counted); other debtors still consent.
await agentClient.settleNetAsAgent({ invoiceIds, payers, consents });`}</code></pre>
          <p>
            Batch pays use the same client: <code>aevum.payBatch(invoiceIds)</code> pays many invoices atomically
            (approving exactly the batch total first), <code>payBatchAsAgent</code> for agents. On V3,{" "}
            <code>createInvoicesBatch</code> creates up to 128 invoices in one transaction. Reads include{" "}
            <code>agentOf</code>, <code>remainingSpend</code>, <code>isPayeeAllowed</code>, <code>nameOf</code>{" "}
            and <code>custodyBalance()</code> — the contract&apos;s token balance, always 0.
          </p>
        </section>

        <section id="merchant">
          <h2>Merchant guide</h2>

          <h3>Create an invoice</h3>
          <p>
            <code>createInvoice(amount, memo, dueAt)</code> fixes the creator, amount, memo and due date in contract
            storage and returns <code>invoiceId = keccak256(creator, nonce)</code>. The amount must be non-zero and{" "}
            <code>dueAt</code> is either 0 (no expiry) or a future unix timestamp; past it, <code>statusOf</code>{" "}
            reports the invoice Expired and payments revert. From the app:{" "}
            <Link href="/invoices/new">New invoice</Link> → amount, memo, optional due date → share the payment link (
            <code>/pay/&lt;invoiceId&gt;</code>) or its QR code. The buyer pays the exact amount —{" "}
            <code>pay</code> reverts with <code>AmountMismatch</code> on any other value, and a second payment reverts
            with <code>AlreadyPaid</code>. On V3, <code>createInvoicesBatch(amounts, memos, dueAt)</code> creates
            up to 128 invoices in one transaction (each still gets its own id, <code>InvoiceCreated</code> event
            and receipt); batch <em>payment</em> (<code>payBatch</code>) is live since V2.
          </p>

          <h3>Confirmation of payee: merchant names</h3>
          <p>
            <code>registerName(name)</code> binds a unique human-readable name (1–32 bytes, one per address;
            re-registering frees the old name) to your merchant address on-chain. The pay page reads{" "}
            <code>nameOf(creator)</code> from the contract and shows name + address before the buyer signs anything —
            the on-chain equivalent of a confirmation-of-payee check, so a swapped payment link is visible before
            money moves. <code>merchantOfName(name)</code> resolves a name back to its address.
          </p>

          <h3>Refunds and cancels</h3>
          <ul>
            <li>
              <strong>Refund</strong> — <code>refund(invoiceId)</code>: creator only, Paid invoices only, exactly once,
              for the full invoice amount back to the recorded payer. Because the contract never escrows funds, the
              creator first approves the contract for the amount; the refund is an atomic creator → payer transfer. A
              second refund reverts with <code>NotPaid</code>.
            </li>
            <li>
              <strong>Cancel</strong> — <code>cancelInvoice(invoiceId)</code>: creator only, Open invoices only. A
              cancelled (or expired, or refunded) invoice can never be paid — later payments revert with{" "}
              <code>InvoiceNotOpen</code>.
            </li>
          </ul>

          <h3>Receipts and reconciliation</h3>
          <p>
            Every payment emits a <code>Paid(invoiceId, payer, amount)</code> event and gets a per-invoice receipt
            page read from the chain (shareable link, print / save as PDF, explorer links). The dashboard and invoice
            manager (search, filter by status, sort, expiry countdown, CSV export) and the{" "}
            <Link href="/activity">Activity</Link> feed are all read from contract events — there is no off-chain
            ledger to reconcile against. Netting-settled invoices keep individual receipts: a settlement flips each
            invoice to Paid with its own payer record, it does not collapse accounting into one net transfer.
          </p>

          <h3>Post-quantum attestation anchors</h3>
          <p>
            <code>anchorAttestation(invoiceId, hash)</code> lets the creator anchor a hash to an invoice exactly once,
            immutably, before or after payment. <code>examples/pq-attest.mjs</code> produces a real NIST FIPS 204
            ML-DSA-65 signature over the canonical invoice terms and prints the hash to anchor; anyone can re-verify
            the signature off-chain against the anchored hash. The anchor is evidence, not a payment gate — payments
            stay EIP-3009 today, and the ERC-1271 consent path is the migration route for PQ-authorized settlement.
          </p>

          <h3>Sell over HTTP (x402)</h3>
          <p>
            Every invoice is also payable over HTTP 402 at <code>/api/x402/invoice/&lt;id&gt;</code>: the route
            returns the payment requirements, settles the signed EIP-3009 authorization, and returns the on-chain
            receipt — so an API seller can price per request with an invoice as the receipt. See{" "}
            <code>examples/x402-pay.mjs</code>.
          </p>
        </section>

        <section id="agents">
          <h2>Agent guide</h2>
          <p>
            An agent is a separate wallet registered on-chain under an owner, with rails the contract enforces on
            every payment path. The core design point: <strong>an agent cannot invent a payment</strong>.{" "}
            <code>payAsAgent</code> takes only an <code>invoiceId</code> — there is no recipient parameter and no
            amount parameter. The payee and amount were fixed by the merchant in <code>createInvoice</code>; the
            contract reads them from storage, enforces the exact amount, and flips the invoice to Paid before any
            token moves. A hijacked or prompt-injected agent can therefore only settle real merchant invoices at their
            exact amounts, inside its rails — it cannot redirect funds to an attacker address or inflate an amount,
            because the contract gives it no field to set.
          </p>

          <h3>Registration: spend limit + expiry</h3>
          <p>
            <code>registerAgent(name, agentAddress, spendLimit, expiry)</code> — the name is unique among active
            agents, the limit must be non-zero and the expiry in the future. The agent pays with its own key; funds
            are pulled from the <em>owner</em> via <code>transferFrom(owner, merchant, amount)</code>, so the owner
            approves the contract for up to the limit and that ERC-20 allowance bounds every pull even below the
            on-chain cap. <code>spent</code> is tracked on-chain (<code>spentOf</code>, <code>remainingSpend</code>,{" "}
            <code>isAgentActive</code> are public reads). Register from the <Link href="/agents">Agents</Link> page or
            the SDK; per-agent spent/limit progress and payment history are shown in the app.
          </p>

          <h3>Payee allowlist</h3>
          <p>
            By default an agent may pay any merchant&apos;s invoice within its limit.{" "}
            <code>setAgentAllowlistOnly(agent, true)</code> switches it to allowlist-only mode and{" "}
            <code>setAgentPayee(agent, merchant, allowed)</code> manages the set (owner-only;{" "}
            <code>isPayeeAllowed</code> is the public read). The allowlist is enforced on every agent path — single
            pay, gasless pay, batch and netting — and re-registering a revoked agent starts a fresh allowlist epoch,
            so stale permissions never resurrect.
          </p>

          <h3>Revocation</h3>
          <p>
            <code>revokeAgent(agentAddress)</code> takes effect immediately for every later payment, including
            gasless authorizations signed before the revoke (proven live: attack #14 in{" "}
            <code>docs/ATTACK-TEST.md</code>). Expiry works the same way — after <code>expiry</code>, every agent path
            reverts. Revoke, expiry, allowlist and limit are all checked <em>before</em> any token movement, each with
            a named error. Re-registering a revoked agent is allowed and resets <code>spent</code> to zero.
          </p>

          <h3>Gasless agent payments</h3>
          <p>
            The agent key alone can never produce a valid gasless authorization:{" "}
            <code>payAsAgentWithAuthorization</code> requires the <em>owner&apos;s</em> EIP-3009 signature, with the
            nonce bound to the invoice (<code>authorizationNonce(invoiceId) = keccak256(contract, invoiceId)</code>),
            so a signature for one invoice cannot be replayed onto another. The relayer submits it and pays the gas;
            the same revoke/expiry/allowlist/limit checks run on-chain.
          </p>

          <h3>V3 (live): sub-agent delegation + guardian kill-switch</h3>
          <p>
            Two agent features ship in <code>AevumPayV3</code> (live on testnet; they do not exist on the V2
            contract):
          </p>
          <ul>
            <li>
              <strong>Sub-agent delegation</strong> (<code>registerSubAgent</code>) — the owner, or a registered
              agent itself, delegates a bounded slice of the parent&apos;s remaining budget to a sub-agent. Every
              sub payment debits the gross <code>spent</code> of the sub <em>and every ancestor</em>, so a sub can
              never outspend its parent&apos;s remaining budget; revoking or expiring any ancestor disables the
              whole subtree instantly. Depth is capped at 4; <code>chainRemaining(agent)</code> reports the
              effective budget across the chain. Proven live: a sub-agent paid an invoice with parent and sub both
              debited 0.005 tUSD8 (tx <code>0xc71d15df…</code>).
            </li>
            <li>
              <strong>Guardian kill-switch</strong> (<code>setAgentGuardian</code>) — the owner appoints a guardian
              that can revoke the agent instantly (event <code>GuardianKillSwitch</code>) but can never spend,
              raise limits, or change allowlists — incident response without holding the owner key. Proven live:
              guardian revoked the parent (tx <code>0xac030943…</code>) and the sub-agent&apos;s next payment
              reverted with the invoice still Open.
            </li>
          </ul>
          <p>
            The SDK exposes both (<code>registerSubAgent</code>, <code>setAgentGuardian</code>,{" "}
            <code>chainRemaining</code>) when constructed against the V3 address. On V2, use the equivalent rails:
            separate registered agents per task, tight limits and short expiries, allowlist-only mode for production
            agents, and owner-key revocation as the kill-switch.
          </p>

          <h3>V4 (live): approval queue, CoP skeletons, subscriptions, ERC-8004</h3>
          <p>
            Four features ship in <code>AevumPayV4</code> + <code>AevumSubscriptions</code> (live since 5 Dec 2026,
            source verified; V4 keeps the whole V3 surface):
          </p>
          <ul>
            <li>
              <strong>Human approval queue</strong> (<code>setAgentAutoApproveLimit</code>,{" "}
              <code>requestAgentPayment</code>) — agent payments at or below the auto-approve limit execute
              instantly; above it, every payment path (direct, batch, gasless, netting) reverts{" "}
              <code>ApprovalRequired</code> and the agent queues a request instead. The root owner approves or
              rejects on the <Link href="/approvals">Approvals page</Link>; approval re-runs every rail (limit
              chain, allowlist, expiry, invoice still open) before paying. Requests expire after 24h; guardians
              can kill an agent but can never approve. Proven live: request #1 approved and paid, #2 rejected then
              paid by a human, #3 a sub-agent request approved by the root owner with chain debiting.
            </li>
            <li>
              <strong>Confirmation-of-Payee skeletons</strong> — merchant names are unique by confusable skeleton
              (lowercase; <code>-_. </code> dropped; <code>0→o 1→l 3→e 5→s 8→b @→a $→s</code>), so{" "}
              <code>m0dtd0ct0r</code> can never impersonate <code>modtdoctor</code>. Name changes are timelocked
              24h with the skeleton re-checked at execution; the pay page and x402 responses surface any pending
              change before you sign.
            </li>
            <li>
              <strong>Subscriptions</strong> (<code>AevumSubscriptions</code>) — recurring plans collected
              period-by-period on the <Link href="/subscriptions">Subscriptions page</Link>. Each collect creates
              and pays that period&apos;s invoice atomically; missed periods are forgiven, never stacked.
              Subscriptions can be agent-funded, debiting the agent chain gross like any agent payment.
            </li>
            <li>
              <strong>ERC-8004 identity</strong> (<code>setAgentIdentity</code>) — bind an agent key to an
              IdentityRegistry entry. The demo agent is registered live (registry <code>0x0F38…83f</code>,
              identityId 9); machine-readable discovery lives at <code>/llms.txt</code> and{" "}
              <code>/.well-known/mcp.json</code>.
            </li>
          </ul>
        </section>

        <section id="mcp">
          <h2>MCP server</h2>
          <p>
            <code>examples/mcp-server.mjs</code> is a minimal Model Context Protocol server (stdio, JSON-RPC 2.0) that
            lets an AI assistant use Aevum Pay with a scoped agent key. The server holds one throwaway testnet key
            and can never exceed the agent&apos;s on-chain rails — the contract enforces them. Without a key it is
            read-only.
          </p>
          <pre className="code"><code>{`cd examples && npm install
AGENT_PRIVATE_KEY=0x… AGENT_ADDRESS=0x… AEVUMPAY_V4=${V4} \\
  claude mcp add aevum-pay -- node examples/mcp-server.mjs`}</code></pre>
          <p>
            Env: <code>RPC_URL</code> (default <code>https://rpc-test.qday.info</code>), <code>AEVUMPAY_V4</code>{" "}
            (preferred; defaults to the verified V4 deployment and enables the netting, CoP and approval-queue
            tools), <code>AEVUMPAY_V2</code> / <code>AEVUMPAY_V1</code> (fallbacks),{" "}
            <code>AGENT_PRIVATE_KEY</code> + <code>AGENT_ADDRESS</code> (the registered agent). Discovery index:{" "}
            <code>/.well-known/mcp.json</code>. Tools exposed:
          </p>
          <div className="table-wrap">
            <table className="data docs-table">
              <thead>
                <tr><th>Tool</th><th>What it does</th></tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row"><code>aevum_invoice_status</code></th>
                  <td>Reads an invoice (creator, payer, amount, status, memo) from the contract. Read-only.</td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_create_invoice</code></th>
                  <td>
                    Creates an invoice — <code>amount</code> in tUSD8 base units (6 decimals), <code>memo</code>,{" "}
                    <code>dueAt</code> unix seconds (0 = no expiry). Returns the invoiceId and payment-link path.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_pay_as_agent</code></th>
                  <td>
                    Pays an invoice via <code>payAsAgent</code>. The contract enforces the agent&apos;s spend limit,
                    expiry, revoke state and payee allowlist; the agent can only settle real invoices at exact amounts.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_preview_net</code></th>
                  <td>
                    Previews a netting settlement (V4/V2): parties, net positions, gross, netMoved — plus the{" "}
                    <code>setHash</code> debtors consent over. Read-only.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_settle_net_as_agent</code></th>
                  <td>
                    Settles a netting set via <code>settleNetAsAgent</code>. The agent owner&apos;s entries need no
                    consent signature (agent rails apply, gross-counted); every other net debtor supplies{" "}
                    <code>{"{maxDebit, expiry, signature}"}</code> over the preview&apos;s setHash, in parties order
                    skipping the owner.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_resolve_merchant_name</code></th>
                  <td>
                    Confirmation of Payee (V4): resolves any spelling of a merchant name through its confusable
                    skeleton to the one true merchant, with live name + pending timelocked change. Read-only.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_request_agent_payment</code></th>
                  <td>
                    Queues an over-threshold agent payment for human approval (V4) when <code>payAsAgent</code>{" "}
                    reverts <code>ApprovalRequired</code>; the owner decides on the Approvals page.
                  </td>
                </tr>
                <tr>
                  <th scope="row"><code>aevum_agent_identity</code></th>
                  <td>Reads an agent&apos;s ERC-8004 identity binding (registry + agentId). Read-only.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            Note the unit difference: MCP amounts are raw base-unit strings (e.g. <code>&quot;500000&quot;</code> =
            0.5 tUSD8), while the SDK takes <code>bigint</code> base units via its <code>tusd8(&quot;0.5&quot;)</code>{" "}
            helper. The server pads gas explicitly because Aevum&apos;s{" "}
            <code>eth_estimateGas</code> underestimates; only gasUsed is charged.
          </p>
        </section>

        <section id="relayer">
          <h2>The relayer (gasless mode)</h2>
          <p>
            <code>POST /api/relay</code> accepts a signed EIP-3009 authorization and submits it. Its rails: only this
            AevumPay contract, only <code>payWithAuthorization</code> / <code>payAsAgentWithAuthorization</code>; the
            amount is read from the invoice on-chain (never trusted from the request); paid, cancelled or expired
            invoices are refused; every call is simulated first; per-IP and per-payer rate limits plus a daily cap
            apply. The relayer never holds funds and never sees a private key — it only submits signatures the payer
            already made. It holds only a throwaway testnet key for gas; if it runs dry, gasless pauses and standard
            pay is unaffected.
          </p>
        </section>

        <section id="security">
          <h2>Security</h2>
          <p>
            The safety claims are proven against the deployed contracts, not just asserted. Full record with tx
            hashes: <code>docs/ATTACK-TEST.md</code> and <code>ONCHAIN-EVIDENCE.md</code> §F–G.
          </p>

          <h3>Live attack runs: 17/17 and 16/16 refused on-chain</h3>
          <ul>
            <li>
              <strong>V1 (2 Dec 2026):</strong> 17 attack transactions fired at the deployed contract — wrong and
              zero amounts, double payments, agent impersonation, over-limit agent spends, garbage signatures,
              revoked agents (including a pre-signed gasless authorization submitted <em>after</em> the revoke),
              double refunds, paying cancelled/refunded invoices — <strong>17/17 refused</strong> with a named error
              each, while the 10 honest transactions in the same run all succeeded and the contract&apos;s tUSD8
              balance stayed 0. Every refusal is a failed transaction you can open in the explorer.
            </li>
            <li>
              <strong>V2 (3 Dec 2026):</strong> 16/16 broadcast attack transactions refused on-chain — forged,
              wrong-setHash, expired and over-<code>maxDebit</code> consents, consent replay, allowlist bypass,
              gross-limit cycle evasion, revoked-agent netting, duplicate/cancelled set members, and a
              zero-allowance settlement that reverted atomically with both target invoices read back Open.
            </li>
            <li>
              <strong>Local suites:</strong> 255 tests passing, 0 failing — v1 116 + v2 72 + v3 18 + v4 49 (plus 11
              fork tests vs the real tUSD8), including 94 adversarial Foundry tests (malleable signatures, cross-contract replay, reentrant token,
              hijacked-agent damage capped exactly at the limit), fuzzers at 10,000 runs each (including a
              mesh-conservation fuzzer proving each party&apos;s balance delta equals its previewed net), stateful
              invariant campaigns over 128,000 handler calls (agent <code>spent</code> ≤ limit; contract token
              balance always 0; merchant balance always equals paid − refunded), V3 delegation tests (chain
              debiting, dynamic parent exhaustion, revoke cascade, guardian kill-switch), and V4 tests (approval
              lifecycle incl. approve-after-revoke, CoP lookalikes + timelock, subscription collect/cancel paths,
              gated-hook access control).
            </li>
          </ul>

          <h3>Consent caps and atomic settlement</h3>
          <p>
            Netting consent is explicit and bounded: <code>setHash</code> binds the exact ordered invoice set and
            payer assignment, <code>maxDebit</code> caps the signer&apos;s net debit, <code>expiry</code> bounds
            validity, and settled invoices become Paid so a consent cannot be replayed. Settlement is atomic — if any
            debtor&apos;s allowance or balance is short, the whole transaction reverts and no invoice is half-paid.
            Agent entries count gross against the spend limit, so cycles cannot launder limit usage. Invoices pay
            exactly once for exactly their stored amount on every path (single, batch, agent, netting); EIP-3009
            nonces are bound per invoice; the contract uses OpenZeppelin <code>SafeERC20</code> +{" "}
            <code>ReentrancyGuard</code> with checks-effects-interactions.
          </p>

          <h3>What is NOT guaranteed</h3>
          <ul>
            <li>
              <strong>Testnet only.</strong> tUSD8 is a demo token with no real value; nothing here is a mainnet
              deployment or a promise of one.
            </li>
            <li>
              <strong>No third-party audit.</strong> The evidence is the test suites, fuzzers, invariants and live
              attack runs above — thorough, reproducible, and not a substitute for an external audit before real
              funds.
            </li>
            <li>
              <strong>Allowances are standing consent.</strong> A debtor&apos;s ERC-20 allowance is bounded per
              settlement by the consent&apos;s <code>maxDebit</code>, but owners should still size allowances to
              their agent limits, as with <code>payAsAgent</code> — an unlimited approval is broader than any single
              consent.
            </li>
            <li>
              <strong>Netting needs cooperation and cycles.</strong> A debtor who will not sign is not in the set,
              and a one-directional book saves no value (netMoved = gross); it still settles atomically in one
              transaction.
            </li>
            <li>
              <strong>The PQ anchor is evidence, not a payment gate.</strong> Payments are EIP-3009-authorized today;
              PQ-authorized settlement arrives via ERC-1271 smart accounts, not via the anchor.
            </li>
            <li>
              <strong>The relayer is a convenience, not a custodian.</strong> It can only submit signatures payers
              already made, for amounts read on-chain; worst case it pauses gasless mode. Standard pay never depends
              on it.
            </li>
          </ul>
        </section>

        <section id="testnet">
          <h2>Testnet reference</h2>
          <div className="card">
            <dl className="kv" style={{ fontSize: 14 }}>
              <dt>Network</dt>
              <dd>QDay Aevum Testnet · chain 44005</dd>
              <dt>RPC</dt>
              <dd>https://rpc-test.qday.info</dd>
              <dt>Explorer</dt>
              <dd>
                <a href="https://explorer-test.qday.info" target="_blank" rel="noreferrer">explorer-test.qday.info</a>
              </dd>
              <dt>AevumPay (v1)</dt>
              <dd>
                <a href={addressUrl(V1)} target="_blank" rel="noreferrer">{V1}</a> · deploy block 4,483,675
              </dd>
              <dt>AevumPayV2</dt>
              <dd>
                <a href={addressUrl(V2)} target="_blank" rel="noreferrer">{V2}</a> · deploy block 4,735,259 — netting,
                batch pays, agent allowlists, merchant names, PQ attestation anchors
              </dd>
              {v3Address && (
                <>
                  <dt>AevumPayV3</dt>
                  <dd>
                    <a href={addressUrl(v3Address)} target="_blank" rel="noreferrer">{v3Address}</a> · batch create,
                    128-invoice sets, sub-agent delegation, guardian kill-switch
                  </dd>
                </>
              )}
              <dt>AevumPayV4</dt>
              <dd>
                <a href={addressUrl(v4Address)} target="_blank" rel="noreferrer">{v4Address}</a> · deploy block
                4,907,796 — approval queue, CoP skeletons, ERC-8004 binding
              </dd>
              <dt>AevumSubscriptions</dt>
              <dd>
                <a href={addressUrl(subscriptionsAddress)} target="_blank" rel="noreferrer">{subscriptionsAddress}</a> ·
                deploy block 4,907,800 — recurring plans collected against V4
              </dd>
              <dt>Token</dt>
              <dd>
                tUSD8 ·{" "}
                <a href={addressUrl(TOKEN)} target="_blank" rel="noreferrer">{TOKEN}</a> · 6 decimals · EIP-3009
              </dd>
              <dt>Faucets</dt>
              <dd>
                <a href="https://faucet.qday.info/en" target="_blank" rel="noreferrer">faucet.qday.info</a> or QDay
                Discord <code>/faucet</code> (tQDAY for gas + tUSD8)
              </dd>
              <dt>Source</dt>
              <dd>Verified on the Aevum explorer (solc 0.8.24, optimizer 200 runs, Shanghai)</dd>
              <dt>Netting totals</dt>
              <dd>
                {combinedSettlements} settlements · {combinedPayments} payments netted live across V2+V3+V4
                (V2 snapshot: {v2GrossTusd8} → {v2NetMovedTusd8} tUSD8, {v2SavedPct.toFixed(1)}% never moved,
                verified at block {v2AsOfBlock.toLocaleString("en-US")}) — live figures on the{" "}
                <Link href="/netting">Netting page</Link>
              </dd>
            </dl>
          </div>
          <p>
            V1, V2, V3 and V4 are companions: each version re-implements every earlier function with identical
            semantics and adds its own surface, so existing invoices and agents keep working on their contract while
            new flows use the newest. V3 is live — its address is in the table above; treat any other
            &quot;V3&quot; address as unverified.
          </p>
        </section>

        <section id="compare">
          <h2>How it compares</h2>
          <p>
            Aevum Pay covers the whole payment flow — not one step of it. The table below compares it neutrally with
            the two narrower shapes a payment app can take.
          </p>
          <div className="table-wrap">
            <table className="data docs-table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Aevum Pay</th>
                  <th>Escrow-only</th>
                  <th>Payment-gate-only</th>
                </tr>
              </thead>
              <tbody>
                <tr><th scope="row">Invoices (amount, memo, due date)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Payment link + QR code</th><td>Yes</td><td>—</td><td>Link only</td></tr>
                <tr><th scope="row">Exact-amount + single-payment enforcement</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">Confirmation of payee (merchant names)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">On-chain receipt per payment</th><td>Yes</td><td>Partial</td><td>Yes</td></tr>
                <tr><th scope="row">Dashboard + invoice management + CSV</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">AI agent registry (ERC-8004-style)</th><td>Yes</td><td>Partial</td><td>—</td></tr>
                <tr><th scope="row">Agent spend limit + expiry + instant revoke</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Agent payee allowlist</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Gasless EIP-3009 (human + agent)</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">Batch pays (one tx, many invoices)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Non-custodial multilateral netting</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Live activity feed from contract events</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">No escrow (funds never held)</th><td>Yes</td><td>No (holds funds)</td><td>Yes</td></tr>
              </tbody>
            </table>
          </div>
          <p>
            Against custodial clearing-house designs specifically: those pool collateral in the contract and keep an
            internal balance ledger, so sellers accept vouchers and wait for the next epoch, trusting the
            operator&apos;s solvency check in between. Aevum Pay&apos;s netting keeps the throughput win — one
            transaction, net-only movement — with no honeypot (contract balance 0), no settlement window (Paid means
            paid in the same transaction) and no operator (anyone can submit; the contract recomputes every net and
            verifies every consent itself).
          </p>
        </section>

        <section id="faq">
          <h2>FAQ</h2>
          <dl className="faq">
            <dt>Is tUSD8 real money?</dt>
            <dd>No. This is a testnet demo token with no real value.</dd>
            <dt>Can an invoice be paid twice?</dt>
            <dd>No — the contract reverts with AlreadyPaid, and the app checks the status before you sign anything.</dd>
            <dt>What if I pay the wrong amount?</dt>
            <dd>You can&apos;t: the contract reverts with AmountMismatch unless the amount equals the invoice exactly.</dd>
            <dt>Can a revoked agent still pay?</dt>
            <dd>No. Revocation takes effect immediately for every later payment, on-chain — including gasless authorizations signed before the revoke.</dd>
            <dt>Where does the money sit between payment and receipt?</dt>
            <dd>Nowhere — each payment is one atomic transfer from payer to seller. The contract never holds balances.</dd>
            <dt>How can a settlement move less than the invoices total?</dt>
            <dd>
              Netting cancels offsetting obligations: only each party&apos;s net position transfers, debtor →
              creditor directly. A perfect cycle moves 0 while every invoice still becomes Paid with its own receipt.
              Gross is what was owed; netMoved is what actually transferred.
            </dd>
            <dt>Who can submit a netting settlement?</dt>
            <dd>
              Anyone. The submitter is not trusted — the contract recomputes every net and verifies every
              debtor&apos;s EIP-712 consent (exact set, capped debit, expiry) itself.
            </dd>
            <dt>What is V3, and is it live?</dt>
            <dd>
              V3 is live on testnet (address in the reference above): batch invoice creation, 128-invoice netting
              sets, hierarchical sub-agent delegation with chain-enforced budgets, and a guardian kill-switch. The
              delegation + guardian flow and a 12,288-payment live epoch run are proven with on-chain receipts in
              the repo evidence.
            </dd>
          </dl>
        </section>
      </div>
    </main>
  );
}
