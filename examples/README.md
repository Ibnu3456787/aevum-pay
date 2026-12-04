# Examples — agent integrations

Testnet only (QDay Aevum, chain 44005). Use throwaway keys funded from the
QDay faucet; never a real wallet.

```bash
cd examples && npm install
```

## `x402-pay.mjs` — pay an invoice over HTTP 402

Every Aevum Pay invoice is an x402-payable resource. The client fetches the
payment requirements, signs an EIP-3009 `ReceiveWithAuthorization`, and
settles through the app's relayer — the payer needs tUSD8 only, no gas.

```bash
PAYER_PRIVATE_KEY=0x… node x402-pay.mjs <invoiceId>
```

Discovery: `GET /api/x402` on the live demo lists the resources.

## `mcp-server.mjs` — let an AI assistant use Aevum Pay

A minimal MCP server (stdio) holding one scoped agent key. Tools:
`aevum_invoice_status`, `aevum_create_invoice`, `aevum_pay_as_agent`,
`aevum_preview_net`, `aevum_settle_net_as_agent`. The contract enforces the
agent's spend limit, expiry, revoke state and payee allowlist — the server
cannot exceed them.

```bash
AEVUMPAY_V2=0x… AGENT_PRIVATE_KEY=0x… AGENT_ADDRESS=0x… \
  claude mcp add aevum-pay -- node examples/mcp-server.mjs
```

## `pq-attest.mjs` — post-quantum invoice attestation

Signs the canonical invoice terms with NIST FIPS 204 ML-DSA-65 and prints
the `keccak256(signature)` hash to anchor on-chain via
`AevumPayV2.anchorAttestation`. Verify re-checks a signature against its
anchored hash. See [docs/NETTING.md](../docs/NETTING.md).

## SDK examples — `@aevum-pay/sdk` end-to-end

Three runnable examples built on the TypeScript SDK in `packages/sdk`
(linked here via a `file:` dependency). Each generates throwaway actor keys
into `~/workspace/qday-aevum/keys/sdk-examples.json` (mode 600), funds them
with tiny tQDAY/tUSD8 amounts from the testnet-buyer key, simulates before
every broadcast, and verifies events, statuses and balances on-chain:

```bash
node merchant-example.mjs   # create invoice → buyer pays → verify Paid + balances; then a gasless EIP-3009 relay
node agent-example.mjs      # owner registers a capped agent (+ payee allowlist) → agent pays → revoke → payment reverts on-chain
node netting-example.mjs    # 4 parties, 6 invoices: gross 0.017 tUSD8 settles with only 0.004 moving
```

Verified run (4 Dec 2026, chain 44005):

| Example | Key transactions |
|---|---|
| merchant | create `0xeccda2f8…` · pay `0xf8c39e5b…` · gasless relay `0xab65a982…` |
| agent | registerAgent `0xc16ae218…` · payAsAgent `0x6d005dfd…` · revoke `0x108aebe2…` · reverted pay `0x3ea915d5…` |
| netting | settleNet `0x3cab9588…` (gross 17000 → netMoved 4000 base units) |
