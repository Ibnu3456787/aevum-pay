import { addressUrl } from "@aevum-kit/aevum";
import Link from "next/link";

export default function DocsPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">How Aevum Pay works</p>
          <h1>Docs</h1>
          <p className="lede">Everything a user — or a judge — needs to try the demo end to end.</p>
        </div>
      </div>

      <div className="docs-body" style={{ maxWidth: 780 }}>
        <section>
          <h2>Try it in 2 minutes</h2>
          <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 8, color: "var(--text-2)", lineHeight: 1.65 }}>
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
              Open the receipt: it reads the chain and links to the explorer. See every payment on <Link href="/activity">Activity</Link>.
            </li>
          </ol>
        </section>

        <section>
          <h2>Paying as an AI agent</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            On <Link href="/agents">Agents</Link>, register an agent wallet with a spending limit and an expiry. Then approve AevumPay from
            your (owner) wallet for up to that limit — the agent can never spend more, even if its key leaks. The agent pays with{" "}
            <code>payAsAgent</code> using its own key, or gaslessly: you (the owner) sign an EIP-3009 authorization and the relayer submits{" "}
            <code>payAsAgentWithAuthorization</code>. Revoke the agent any time and every later payment reverts.
          </p>
        </section>

        <section>
          <h2>The contract</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            One contract, <code>AevumPay.sol</code> — no escrow, no owner backdoor over anyone&apos;s funds. Every payment moves atomically
            from payer to seller. Amounts must match the invoice exactly; an invoice pays once; EIP-3009 signatures are bound to one
            invoice via <code>authorizationNonce(invoiceId)</code>.
          </p>
          <div className="card">
            <dl className="kv" style={{ fontSize: 14 }}>
              <dt>Network</dt>
              <dd>QDay Aevum Testnet · chain 44005</dd>
              <dt>AevumPay</dt>
              <dd>
                <a href={addressUrl("0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13")} target="_blank" rel="noreferrer">
                  0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13
                </a>
              </dd>
              <dt>AevumPayV2</dt>
              <dd>
                <a href={addressUrl("0xea545EB6131951670C311D16B4E08BEf52D86575")} target="_blank" rel="noreferrer">
                  0xea545EB6131951670C311D16B4E08BEf52D86575
                </a>{" "}
                — adds non-custodial multilateral netting, batch pays, agent payee allowlists, merchant names, and
                post-quantum attestation anchors. See the <a href="/netting">Netting page</a>.
              </dd>
              <dt>Token</dt>
              <dd>tUSD8 · 0x456569838f1d43009A91ebA4263147Afd7233483 · 6 decimals</dd>
              <dt>Source</dt>
              <dd>Verified on the Aevum explorer (solc 0.8.24, optimizer 200 runs, Shanghai)</dd>
            </dl>
          </div>
        </section>

        <section>
          <h2>The relayer (gasless mode)</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            <code>POST /api/relay</code> accepts a signed EIP-3009 authorization and submits it. Its rails: only this AevumPay contract,
            only <code>payWithAuthorization</code> / <code>payAsAgentWithAuthorization</code>; the amount is read from the invoice on-chain
            (never trusted from the request); paid, cancelled or expired invoices are refused; every call is simulated first; per-IP and
            per-payer rate limits plus a daily cap apply. The relayer never holds funds and never sees a private key — it only submits
            signatures the payer already made.
          </p>
        </section>

        <section>
          <h2>How it compares</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            Aevum Pay covers the whole payment flow — not one step of it. The table below compares it neutrally with the two narrower
            shapes a payment app can take.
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
                <tr><th scope="row">On-chain receipt per payment</th><td>Yes</td><td>Partial</td><td>Yes</td></tr>
                <tr><th scope="row">Dashboard + invoice management + CSV</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">AI agent registry (ERC-8004-style)</th><td>Yes</td><td>Partial</td><td>—</td></tr>
                <tr><th scope="row">Agent spend limit + expiry + instant revoke</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Gasless EIP-3009 (human + agent)</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">Live activity feed from contract events</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">No escrow (funds never held)</th><td>Yes</td><td>No (holds funds)</td><td>Yes</td></tr>
              </tbody>
            </table>
          </div>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            On-chain proof for every claim above lives in <code>ONCHAIN-EVIDENCE.md</code> in the repo: the verified testnet deployment,
            the 13/13 local E2E checks with tx hashes and gas numbers, and the relayer rails.
          </p>
        </section>

        <section>
          <h2>FAQ</h2>
          <dl className="faq">
            <dt>Is tUSD8 real money?</dt>
            <dd>No. This is a testnet demo token with no real value.</dd>
            <dt>Can an invoice be paid twice?</dt>
            <dd>No — the contract reverts with AlreadyPaid, and the app checks the status before you sign anything.</dd>
            <dt>What if I pay the wrong amount?</dt>
            <dd>You can&apos;t: the contract reverts with AmountMismatch unless the amount equals the invoice exactly.</dd>
            <dt>Can a revoked agent still pay?</dt>
            <dd>No. Revocation takes effect immediately for every later payment, on-chain.</dd>
            <dt>Where does the money sit between payment and receipt?</dt>
            <dd>Nowhere — each payment is one atomic transfer from payer to seller. The contract never holds balances.</dd>
          </dl>
        </section>
      </div>
    </main>
  );
}
