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
