# ONCHAIN-EVIDENCE.md — Aevum Pay

Every number below can be re-checked on-chain. Three sections: **(A) the real
Aevum testnet deployment**, **(B) the local fork-equivalent E2E runs**
(anvil + MockUSD8), and **(C) the real testnet flows** (same flows as B, run
against the deployed contract + real tUSD8 on 30 Nov 2026). Fork numbers are
**not** testnet numbers; A and C are.

## A. Aevum testnet deployment (real, live)

| Item | Value |
| --- | --- |
| Network | QDay Aevum Testnet, chain **44005** |
| Contract | **AevumPay** — `0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13` |
| Deploy tx | `0x8c3f46dd3cd333aabedcdbe329736abfb2e487e12e76b1f40a3a2c4814871109` |
| Deploy block | **4,483,675** |
| Deployer | `0xC4dB483AF4A058a331186F3721cdc5eEB2d9A83C` (fresh, faucet-funded) |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` — confirmed by calling `token()` on-chain |
| Source | **Verified** on the Aevum explorer (Blockscout; solc 0.8.24, optimizer 200 runs, EVM Shanghai) |
| Deploy gas | **2,393,946 gas @ 1 gwei ≈ 0.00239 tQDAY** |
| Deployer balance after deploy | ≈ 0.9976 tQDAY + 5 tUSD8 |

Verify it yourself:

```bash
export RPC=https://rpc-test.qday.info
PAY=0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13
cast code $PAY --rpc-url $RPC            # non-empty bytecode
cast call $PAY "token() returns (address)" --rpc-url $RPC   # 0x4565…3483 (tUSD8)
cast chain-id --rpc-url $RPC             # 44005
```

Links:

- Contract: https://explorer-test.qday.info/address/0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13
- Deploy tx: https://explorer-test.qday.info/tx/0x8c3f46dd3cd333aabedcdbe329736abfb2e487e12e76b1f40a3a2c4814871109

Read-only smoke check (30 Nov 2026, run by the frontend worker): code present,
`token()` returns the real tUSD8, chain 44005, head block 4,484,271. Re-checked
by the verification worker the same day: head block 4,487,442, `token()` still
`0x4565…3483`. **No write transactions were made on testnet by the frontend worker.**

## B. Local E2E runs (anvil 31337 + MockUSD8) — 13/13 checks passed

Run with `web/e2e-local.mjs` against a local anvil and the Next.js dev server
(`NEXT_PUBLIC_NETWORKS=local`, relayer = anvil account 0). Full output in
`web/e2e-evidence.json`. Cumulative totals across the runs (refreshed by the
verification worker after an independent 13/13 re-run on 30 Nov 2026):

| Metric | Count |
| --- | --- |
| Invoices created | 48 |
| Paid | 30 |
| Agent payments (`AgentPayment`) | 12 |
| Agents registered / revoked | 11 / 6 |
| Refunded / cancelled | 5 / 5 |
| Volume | **325 tUSD8** |
| Transactions (all) | 105 |
| Total gas used | 11,462,689 |
| Gasless relay submissions | 17 |

### The 10 flows (each verified on-chain)

| # | Flow | Result |
| --- | --- | --- |
| 1 | Create invoice | ✅ invoice stored, amount + creator correct |
| 2 | Standard pay (approve + `pay`) | ✅ status Paid, seller +10 tUSD8 |
| 3 | Gasless pay via `/api/relay` (`payWithAuthorization`) | ✅ Paid, relayer paid gas |
| 4 | Register agent + `payAsAgent` | ✅ Paid, `spent` = 20 |
| 5 | Agent gasless via relay (`payAsAgentWithAuthorization`) | ✅ Paid, `spent` = 35 |
| 6 | Revoke agent → `payAsAgent` | ✅ reverts `AgentIsRevoked` |
| 7 | Spend limit exceeded → `payAsAgent` | ✅ reverts `SpendLimitExceeded` |
| 8 | Refund | ✅ status Refunded, buyer +10 tUSD8 |
| 9 | Cancel invoice | ✅ status Cancelled, later `pay` reverts |
| 10 | Activity + receipt reads | ✅ `Paid` / `InvoiceCreated` logs + `invoiceOf` match |

### Relayer rails (all verified)

| Rail | Result |
| --- | --- |
| Wrong amount (request ≠ on-chain invoice amount) | ✅ refused 400 |
| Unknown payment kind | ✅ refused 400 |
| Already-paid invoice | ✅ refused 409 |
| Per-IP / per-payer rate limits | ✅ 429 when exceeded (observed during testing) |
| In-flight duplicate guard (120 s) | ✅ second submit refused 409 |

### Sample transactions (local anvil — verify with `cast` against the same anvil)

Gasless human payment (`payWithAuthorization`, relayer `0xf39F…92266`):

- `0x42289fc8cbc93d769f0d10f443eecb7a63160ddae9e18ff77759540ea8b906a6` — **128,461 gas**, success

Gasless agent payment (`payAsAgentWithAuthorization`, relayer `0xf39F…92266`):

- `0xecc460af7de46fef118423f323493b16f3012af4544ad1c38f0093bc0cc49f85` — **145,954 gas**, success

Agent payment, direct (`payAsAgent`, agent `0x6B28…0201`, owner `0xEbDB…2383`):

- `0xaa5d3077b4d1e50fd04892c11bf0b9ec31e00c2653a83ae46570f120d8f7fd96` — invoice `0xe249…6553`, 20 tUSD8

Local contracts (anvil): MockUSD8 `0xdc64a140aa3e981100a9beca4e685f962f0cf6c9`,
AevumPay `0x5fc8d32690cc91d4c39d9d3abcbd16989f875707`, deploy block 6.

## C. Testnet flows (real, 30 Nov 2026 — all 6 flows passed)

Run with `web/e2e-testnet.mjs` (`PHASE=setup|direct|relay`) against the
deployed contract + real tUSD8. Actors are fresh throwaway wallets, funded
from the deployer (testnet funds only, no real value):

| Actor | Address | Funded |
| --- | --- | --- |
| Relayer (gasless) | `0x62AEBdbf390d8FC5128488e3C90Dd5D7E44D6F3E` | 0.1 tQDAY — tx `0xdbbddb713348a712681c1dc7b535da29e23de38efd4361fb466d13019adee8fc` (block 4,488,544) |
| Buyer / demo agent | `0x4A4FFa0dF91Eb4889a61e4A9f685C0cCcfbB4069` | 0.05 tQDAY (`0x708e898fb84d70b1045468a6e38628a558174e870753df6e2d77a385c411474f`, block 4,488,550) + 2 tUSD8 (`0x30ffa9b66ac4b62062769d542dcda0e224a0b9a71f7babcc5d35c4edff8fb841`, block 4,488,556) |

Every invoice below is **0.5 tUSD8**, created by the deployer. Volume moved:
**2.5 tUSD8** paid across 5 payments (0.5 refunded back).

| Flow | Tx hash | Gas used | Block | Explorer |
| --- | --- | --- | --- | --- |
| Create invoice (standard pay) | `0xe84fe494026698c01fba1b1de5f8b6e7ce5ce5b62bf2f2b62011bb37e941f788` | 120,310 | 4,488,559 | [tx](https://explorer-test.qday.info/tx/0xe84fe494026698c01fba1b1de5f8b6e7ce5ce5b62bf2f2b62011bb37e941f788) |
| Standard pay (`pay`) | `0x1ba8e12dad26c0fef6f40eb31f503fbe952b8a7056bf8a79a85f862cc1d96900` | 105,744 | 4,488,606 | [tx](https://explorer-test.qday.info/tx/0x1ba8e12dad26c0fef6f40eb31f503fbe952b8a7056bf8a79a85f862cc1d96900) |
| Register agent `demo-agent` (limit 1 tUSD8, +7d) | `0x506589fbcc96a9b5558f7291968e2e41d5969f0443c19abd11ac10d30a74b6dc` | 163,003 | 4,488,760 | [tx](https://explorer-test.qday.info/tx/0x506589fbcc96a9b5558f7291968e2e41d5969f0443c19abd11ac10d30a74b6dc) |
| Agent pay (`payAsAgent`) | `0x9a65368344c3bf4551d2cb3da9e7a765fc9d795eca7c146e3924de187387b6b5` | 137,241 | 4,488,810 | [tx](https://explorer-test.qday.info/tx/0x9a65368344c3bf4551d2cb3da9e7a765fc9d795eca7c146e3924de187387b6b5) |
| Refund (after a 0.5 pay, `0xee3b9649f92d63c04841e69202881d42828c9b1613ebb0c61051007c59e88c63`) | `0x88645d9b9ccb029d33b5c2de2c7de9a046bb2d8e34af5ed3c344bb3e2ef92dde` | 67,791 | 4,488,859 | [tx](https://explorer-test.qday.info/tx/0x88645d9b9ccb029d33b5c2de2c7de9a046bb2d8e34af5ed3c344bb3e2ef92dde) |
| Cancel invoice | `0x9dcb93380f81a86beb19c590f26d13a89bdfe0b881141d55b5b1ce2d30d25c34` | 47,933 | 4,488,865 | [tx](https://explorer-test.qday.info/tx/0x9dcb93380f81a86beb19c590f26d13a89bdfe0b881141d55b5b1ce2d30d25c34) |
| Gasless pay via relayer (`payWithAuthorization`) | `0xab8688a52a7a7d143449cbd247289aa93a30b828b8efe640dda9de238fa9935b` | 151,352 | 4,488,958 | [tx](https://explorer-test.qday.info/tx/0xab8688a52a7a7d143449cbd247289aa93a30b828b8efe640dda9de238fa9935b) |
| Agent gasless via relayer (`payAsAgentWithAuthorization`) | `0x1fb2cb0694c3af39b205bc884c42e1123cd0c3398577e94c54fff6da8293c993` | 161,233 | 4,488,971 | [tx](https://explorer-test.qday.info/tx/0x1fb2cb0694c3af39b205bc884c42e1123cd0c3398577e94c54fff6da8293c993) |

Invoice IDs (verify with `invoiceOf` / `statusOf`): standard pay
`0xf89869d02d63efaf18892a26417787808568d98d0fb7fc47bba51515db30a99c` (Paid),
agent pay `0xf7250ef515bd18df77e3d9e4fc37b63d358c3febbf59934cf67b76b4b610f314`
(Paid, agent `spent` = 1 tUSD8 after both agent flows). Relay liveness:
`GET /api/relay?chainId=44005` on the prod server returned
`{"enabled":true,"relayer":"0x62AEBdbf390d8FC5128488e3C90Dd5D7E44D6F3E"}`.

Full machine-readable log (21 txs, 1,883,024 gas total): `web/e2e-testnet-evidence.json`.
Final balances after the runs: deployer ≈ 0.847 tQDAY + 4 tUSD8; relayer
≈ 0.0996 tQDAY (spent ≈ 0.0004 on 2 relayed txs); buyer 1 tUSD8.

Two testnet-RPC quirks found while running these flows (documented for
anyone reproducing them): (1) `eth_estimateGas` underestimates by ~2–2.6×
(e.g. `pay`: 53,000 estimated vs 105,744 used) — always send with a padded
explicit gas limit; (2) passing an explicit `gasPrice` into
`simulateContract` makes the node reject the simulation ("total cost
exceeds balance") — simulate without it, set gas price only on broadcast.
The EIP-3009 domain on the real tUSD8 was verified first:
`DOMAIN_SEPARATOR` on-chain `0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022`
matches `{name: "tUSD8", version: "2", chainId: 44005}` exactly.

## D. Demo-video flows (real testnet, 30 Nov 2026)

The demo video (`web/demo-shots/`, narration `web/demo-narration.txt`) was
recorded by driving the **real production UI** against the deployed contract
+ real tUSD8 — no fork, no mock. Driver: `web/demo-video.mjs` (injected
EIP-1193 wallet, throwaway keys only). Three invoices, all 0.5 tUSD8,
created by the deployer; a fresh video agent `demo-bot`
(`0x8556A7bA9e8AfD779454A3a9B832FB3eCE5bb14c`, funded 0.02 tQDAY —
`0x3cef0cf7637b9dbac8e2cb48e121208ab6f27a3c1291b30d3764f602453687fe`,
block 4,489,301).

| Step | Tx hash | Gas used | Block | Explorer |
| --- | --- | --- | --- | --- |
| Create V1 "Demo video — Web design" (`0xa353…ab408`) | `0x8c0bb44685c0a4b41a38deab569af468de022f7bab25d079a10d6eaaf1427e0c` | 103,258 | 4,489,826 | [tx](https://explorer-test.qday.info/tx/0x8c0bb44685c0a4b41a38deab569af468de022f7bab25d079a10d6eaaf1427e0c) |
| Create V2 "Demo video — Gasless" (`0xcba8…06b9`) | `0xd68a2a99a7836ebc51e28c949ca972359d8230bfda465ec8b41c570069f4a3db` | 103,222 | 4,489,845 | [tx](https://explorer-test.qday.info/tx/0xd68a2a99a7836ebc51e28c949ca972359d8230bfda465ec8b41c570069f4a3db) |
| V1 standard pay (`pay`, buyer `0x4A4F…4069`) | `0xb5d1ba0239db62faacc391a66f1a8551c070f512cd808e2ac5920c60d592906c` | 100,944 | 4,490,330 | [tx](https://explorer-test.qday.info/tx/0xb5d1ba0239db62faacc391a66f1a8551c070f512cd808e2ac5920c60d592906c) |
| V2 gasless pay (`payWithAuthorization`, relayer `0x62AE…6F3E`) | `0xa593f65f2f8422bdb174d04f625608bee53f26b67964793e3ec7f14ad4f212d6` | 151,352 | 4,489,857 | [tx](https://explorer-test.qday.info/tx/0xa593f65f2f8422bdb174d04f625608bee53f26b67964793e3ec7f14ad4f212d6) |
| Create V3 "Demo video — Agent pay" (`0xaed7…fe4a`) | `0xa53f9bb9b4d99f1097881a074e4f0077e440d4978ab7d0f862ee9a889a4a8de1` | 103,246 | 4,489,889 | [tx](https://explorer-test.qday.info/tx/0xa53f9bb9b4d99f1097881a074e4f0077e440d4978ab7d0f862ee9a889a4a8de1) |
| Register agent `demo-bot` (limit 2 tUSD8, +7d) | `0x2ddbc559d42b2a7108a61d3d580eb50055f00d7548ef83ac816a1091a92fef31` | 162,979 | 4,489,862 | [tx](https://explorer-test.qday.info/tx/0x2ddbc559d42b2a7108a61d3d580eb50055f00d7548ef83ac816a1091a92fef31) |
| Owner approves tUSD8 for agent pay (2 tUSD8) | `0x61d9a32988550cf19a4d65eb36601aa56fc4c27f067949a1321d4f706a8ca3f1` | 55,580 | 4,489,871 | [tx](https://explorer-test.qday.info/tx/0x61d9a32988550cf19a4d65eb36601aa56fc4c27f067949a1321d4f706a8ca3f1) |
| V3 agent pay (`payAsAgent`, `demo-bot`, 0.5 of 2 tUSD8) | `0x339b8d322074e1d14f9f330f0254583211547fc5da62b0152e42418e041055c5` | 137,241 | 4,489,903 | [tx](https://explorer-test.qday.info/tx/0x339b8d322074e1d14f9f330f0254583211547fc5da62b0152e42418e041055c5) |
| Revoke agent `demo-bot` | `0x1da8673183c1ed4100b938859eb179aa67ef8ee5ca5ef8b2a24543a52cff8e6d` | 33,664 | 4,489,913 | [tx](https://explorer-test.qday.info/tx/0x1da8673183c1ed4100b938859eb179aa67ef8ee5ca5ef8b2a24543a52cff8e6d) |

All three invoices verified Paid (`statusOf` = 1) and the agent verified
revoked on-chain after the recording. Video volume: **1.5 tUSD8** paid
(0.5 standard + 0.5 gasless + 0.5 agent). Balances after the video:
deployer **5 tUSD8** (4 + 0.5 V1 + 0.5 V2; V3 paid from the deployer's own
funds, net 0), buyer **0 tUSD8**.

Honesty notes: (1) the first V1 attempt was cut short by a false-positive
wait in the driver (it matched the word "Paid" in the static step text
"The Paid event is your receipt"); the driver was fixed to wait for the
real success notice and V1 was paid properly on the retake —
`0xb5d1ba02…`, block 4,490,330. (2) The 07/11 frames were retaken as
revisits to the already-paid invoices — they show the true Paid badge,
payer and timestamp, not a staged state. (3) The dashboard/activity shots
include a handful of unpaid 0.5 tUSD8 test invoices created while
debugging the video driver, so the "invoices created" count there is
higher than the real demo volume.

## E. Contract tests (Foundry, before deploy)

- `forge test`: **45 unit + 6 fork tests passing, 0 warnings** (see
  `contracts/test/`), Shanghai-safe bytecode (`tools/check-shanghai.mjs`).

## F. Live attack suite (real testnet, 2 Dec 2026 — 17/17 attacks refused)

Seventeen attack transactions were fired at the deployed contract
(`0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13`) from the deployer and a
freshly funded agent wallet. Every attack mined with **status 0** and the
named revert below; the 10 honest transactions in the same run (fund agent,
create ×3, approve, pay, register agent, revoke, cancel, refund) all
succeeded. Contract tUSD8 balance after the run: **0**. Deployer tUSD8
after: **5.0** (self-pay and refund net to zero — no funds created or lost).
Full record: `tools/testnet-attack-results.json`; rerun:
`node web/testnet-attack-suite.mjs`. Narrative:
[docs/ATTACK-TEST.md](docs/ATTACK-TEST.md).

| # | Attack | Revert | Block | Tx |
| --- | --- | --- | --- | --- |
| 1 | pay wrong amount +1 | `AmountMismatch` | 4649692 | [0x641bde9b…](https://explorer-test.qday.info/tx/0x641bde9b26fdf38caf88af6fa07511ca3b319e038ae0b5b656bc38557a03d2df) |
| 2 | pay zero amount | `AmountMismatch` | 4649697 | [0xfa439dba…](https://explorer-test.qday.info/tx/0xfa439dba8c2f7306d23d061683afe210f3c8aa4cfd2dc64e5648a042e8095cc4) |
| 3 | pay nonexistent invoice | `InvoiceNotFound` | 4649699 | [0x528d27b1…](https://explorer-test.qday.info/tx/0x528d27b1c7f23aebc69e0dc85731f2e42b36c011e155993c55810c17884e3be3) |
| 4 | pay already-paid invoice | `AlreadyPaid` | 4649704 | [0x71fbed2c…](https://explorer-test.qday.info/tx/0x71fbed2c6904f580f13054351daa186fc7977780c065df87d8fba3199c7bf45a) |
| 5 | payAsAgent impersonation by non-agent | `NotAgentOwner` | 4649706 | [0x72e2862f…](https://explorer-test.qday.info/tx/0x72e2862f80a63990d8b23c02f3f7c6b7778d0df38542b8265eb2edc72b5de21d) |
| 6 | agent pays over-limit invoice (2 > 1 limit) | `SpendLimitExceeded` | 4649708 | [0x045c2ecb…](https://explorer-test.qday.info/tx/0x045c2ecb6ef3deb67090eebbf9c6e97234d64f84e0218770e52a42929f1e744c) |
| 7 | refund unpaid invoice | `NotPaid` | 4649714 | [0x4f5f013e…](https://explorer-test.qday.info/tx/0x4f5f013e2f58b120ece9e90679a9133b502c6412a90ad4ff62060bb7e0243160) |
| 8 | cancel paid invoice | `InvoiceNotOpen` | 4649719 | [0xc41a6859…](https://explorer-test.qday.info/tx/0xc41a685916b08373e1d9abb91d13241de3ef0948ac656d258a1dff1af676990c) |
| 9 | gasless pay with garbage signature | `FiatTokenV2: invalid signature` | 4649721 | [0x8180448d…](https://explorer-test.qday.info/tx/0x8180448de5be7253ad15711b5f931f913ba30c4e7299530da33920098090bb44) |
| 10 | register duplicate agent name | `NameTaken` | 4649726 | [0xd464e2d2…](https://explorer-test.qday.info/tx/0xd464e2d2945ab7737f9e8b64a8d253a571b88edafd4e85a515afc495e4eb7717) |
| 11 | create zero-amount invoice | `ZeroAmount` | 4649728 | [0x44134051…](https://explorer-test.qday.info/tx/0x44134051ca89bc680d9a123ccb6e553405bc987a0d2bb35f58b90deaa2efe3c1) |
| 12 | register agent with past expiry | `InvalidExpiry` | 4649734 | [0xa820ca21…](https://explorer-test.qday.info/tx/0xa820ca21e478e22bf3ed72c9b50cee7f967a264fade273f24ef60b6d40fc6598) |
| 13 | revoked agent pays | `AgentIsRevoked` | 4649745 | [0x09880021…](https://explorer-test.qday.info/tx/0x0988002115ca1505ff777389a88771c3ac88e7137fd1406cc0b1bd96633cfe91) |
| 14 | gasless agent pay after revoke (pre-signed) | `AgentIsRevoked` | 4649750 | [0xe7855ec0…](https://explorer-test.qday.info/tx/0xe7855ec0c012f3d0a266bc15a707f34bb275e9b72caafee5c4af537cb6c8e52e) |
| 15 | pay cancelled invoice | `InvoiceNotOpen` | 4649757 | [0x9f5da133…](https://explorer-test.qday.info/tx/0x9f5da133759c3acfd219363eb3a934b99ee41f4a4572c4d5b9404b032f207bad) |
| 16 | double refund | `NotPaid` | 4649764 | [0xf472937e…](https://explorer-test.qday.info/tx/0xf472937ec38cd99d35158ab1a229b52df4dd156c216d6d365a40da40c48ee147) |
| 17 | pay refunded invoice | `InvoiceNotOpen` | 4649766 | [0xa3a37d2c…](https://explorer-test.qday.info/tx/0xa3a37d2cac96ed7a7ac85411c6b7340ccdc5f764bf79417876230531a116b0c6) |

The local suite grew at the same revision (§E superseded): **116 tests
passing, 0 failing** — 45 unit + 64 adversarial (56 attack tests + 2 honest-path
controls + 6 fuzzers, verified at 10,000 runs each) + 1 invariant campaign (4 invariants,
128,000 handler calls) + 6 fork tests vs real tUSD8. The deployed contract
is unchanged; only tests and documentation were added.

## §G AevumPayV2 — netting, batch, allowlists, x402, MCP, PQ anchors (3 Dec 2026)

AevumPayV2 is a companion contract: v1 (`0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13`)
is untouched and still live. V2 preserves every v1 function and adds
non-custodial multilateral netting, batch pays, agent payee allowlists,
merchant names (confirmation of payee), and post-quantum attestation anchors.
Design and honest limits: [docs/NETTING.md](docs/NETTING.md). Machine-readable
run record: `tools/v2-testnet-results.json` (script:
`examples/v2-testnet-evidence.mjs`).

### Deploy

| | |
|---|---|
| Contract | `0xea545EB6131951670C311D16B4E08BEf52D86575` ([explorer](https://explorer-test.qday.info/address/0xea545EB6131951670C311D16B4E08BEf52D86575)) |
| Deploy tx | `0xb93e33900c56442d825dcdeee13fac0b6d21c4805715914ac7f7490ba8213409` |
| Block / gas | 4,735,259 / 4,375,615 @ 1 gwei |
| Source | **Verified** on the Aevum explorer (Blockscout "Pass - Verified", solc 0.8.24, optimizer 200, Shanghai) |
| Token | `token()` → tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483`; contract balance 0 at deploy and after every flow below |

### Tests (local, same revision)

**188 forge tests passing, 0 failing** — v1 116 (see §F) + v2 72:
36 unit (zero-move cycle with no approvals at all, asymmetric nets, 4-party
mesh vs `previewNet`, ERC-1271 consent, v1-parity spot checks) + 30
adversarial (forged/wrong-setHash/expired/over-maxDebit consents, replay,
swapped consents, high-s malleable consent, non-1271 contract debtor,
duplicate/cancelled/paid/expired set members, insufficient-allowance
atomicity, gross-limit cycle evasion, revoked-agent netting, allowlist
bypass, reentrant token on `settleNet`/`payBatch`, 33-invoice oversized set)
+ a 4-invariant campaign (128,000 handler calls: contract balance always 0,
agent spent ≤ limit, no invoice paid twice, token conservation) + 5 fork
tests vs real tUSD8. The mesh-conservation fuzzer (2–6 parties, random
invoice sets) passes at **10,000 runs**: every party's balance delta equals
its previewed net, total balances conserved, contract balance 0.
Forge-measured gas: `payBatch` (5) 352,563 vs 5× `pay()` 504,145;
`settleNet` 8-party mesh (10 invoices, gross 44 → net 10) 741,948.

### Live flows (run of 3 Dec 2026; amounts scaled to faucet-limited tUSD8 supply)

| # | Flow | Result | Gas | Tx |
|---|---|---|---|---|
| 1 | Merchant names | `modtdoctor` → deployer, `buyer-shop` → buyer | 30,510 ea. | [`0xebf8a160…`](https://explorer-test.qday.info/tx/0xebf8a160d6b114319656847ae0d26f021cd23944c22af464e7843b88716aef46) |
| 2 | 3-party cycle netting | gross 0.30 → **0 moved**, all balances unchanged, 3 Paid | 200,228 | [`0xa845597f…`](https://explorer-test.qday.info/tx/0xa845597f483ad0d95c38c1db828e090069ce0fabb333e412ce2fce9041423525) |
| 3 | Asymmetric netting | 0.20 vs 0.08 → only 0.12 moved (buyer +0.12) | 185,459 | [`0xea318b84…`](https://explorer-test.qday.info/tx/0xea318b8423040fefe5dd6d6ab9d147b7022cafbb98cbc2818694669a84bd98aa) |
| 4 | Agent netting (mixed consents) | 3 invoices; agent `spent` += **0.16 gross** while 0.18 moved | 294,559 | [`0x4753edf3…`](https://explorer-test.qday.info/tx/0x4753edf35b23be01bc2e6d1b8391cc1c6bb2454adbf15ae6f28faf84777f459f) |
| 5 | `payBatch` vs 5 singles | **354,996 vs 547,835 gas — 36.0% cheaper** | — | [`0x3ed98d3b…`](https://explorer-test.qday.info/tx/0x3ed98d3b3d083991e35d56019219c6d68764959f7e17f3a64c97f1c1485884b3) |
| 6 | Agent batch (3) | `spent` 0.16 → 0.22 | 255,732 | [`0xf32848c4…`](https://explorer-test.qday.info/tx/0xf32848c4046f12f95e89e567bc21718dbd0fd1722854f285956809733ae84fde) |
| 7 | Payee allowlist | non-allowlisted payee refused (attack #1 below); after `setAgentPayee`, paid | 133,792 | [`0xadf2edfc…`](https://explorer-test.qday.info/tx/0xadf2edfced675f67f715207f71604a254ff44f9d63b2535568f13e3580e59ec4) |
| 8 | ML-DSA-65 attestation anchor | invoice `0xc1dd2623…`, hash `0xd31d2a2b…` on-chain == keccak256(sig); off-chain verify ✓ | 48,433 | [`0xd503114c…`](https://explorer-test.qday.info/tx/0xd503114cdbf9b9c6b4ba7eecea220a335c4d81e79cbe2d92b86789eae7e7cfa4) |
| 9 | Swarm (10 epochs × 6-actor ring + rotating pair) | **80 payments settled in 20 settlement txs**, gross 0.80 → net 0.10 | 5,610,096 (settlements) | §G run record |
| 10 | Honest settle after the attack set | same set the attacks targeted settles cleanly once consented + approved | 190,247 | [`0x4900b7ec…`](https://explorer-test.qday.info/tx/0x4900b7ec9b85d81102662e26977dbba162880fa4da1612d689e6b964c819a020) |

Run totals: **90 payments netted, 1.83 tUSD8 gross → 0.43 moved (76.5% never
moved)**, contract balance 0 throughout. Chain-wide at block 4,737,039
(includes two earlier partial evidence runs): **29 settlements, 103 payments,
4.39 gross → 1.03 moved (76.5%)**. The Netting page in the app reads these
events live.

### Scale run (3 Dec 2026, second run — 20 actors, 25 epochs)

Script: `examples/v2-scale-run.mjs`; machine-readable record:
`tools/v2-scale-results.json` (100 settlements, each with its settlement tx
and all 800 invoice-creation txs). 20 actor wallets (deployer, buyer, C–F
from the first run, plus 14 fresh throwaways) ran 25 epochs; each epoch
settled a 20-invoice ring mesh (amounts 0.0020–0.0028 tUSD8, payer = next
actor), an 8-invoice rotating mesh (0.001–0.004), and two asymmetric pairs
(0.003 vs 0.001) — 32 payments / 4 settlements per epoch. Every settle was
simulated first, cross-checked against `previewNet` and an independent
local net computation, consented by each net debtor (EIP-712, maxDebit =
exact net debit), and verified from its `NetSettled` event before recording.

| | |
|---|---|
| Epochs / actors | 25 / 20 |
| Payments netted (this run) | **800** (25 × 32) |
| Settlements (this run) | **100** (25 × 4) |
| Gross → moved (this run) | **1.90 → 0.501 tUSD8 (73.6% never moved)** |
| Blocks | 4,742,472 (first settle [`0x7d605558…`](https://explorer-test.qday.info/tx/0x7d605558d9815b24e3fe7f7f931718711b4c90f34ef2b6cdfc01266b031fa61f)) → 4,745,432 (last [`0x39525ab8…`](https://explorer-test.qday.info/tx/0x39525ab843878228bfff739e02c5eeefe6f9608c2943ee4444533fe75f97e763)) |
| Settlement gas (this run) | 68,512,668 across 100 settle txs (+ 800 create txs) |
| Contract balance | 0 after every settlement |

**Chain-wide totals after the scale run (block 4,745,451), verified by two
independent event reads (viem `getLogs` and `cast logs`, both summing every
`NetSettled` event since deploy block 4,735,259): 129 settlements, 903
payments netted, 6.29 tUSD8 gross → 1.531 moved (75.7% never moved).**

### Live attack transactions — 16/16 refused on-chain

Each was broadcast as a real transaction (not just simulated) and reverted;
the simulated reason matches the on-chain revert. After attack #8 the two
target invoices were read back **Open** (atomicity), then settled honestly
(flow #10).

| # | Attack | Revert | Block | Tx |
|---|---|---|---|---|
| 1 | Agent pays non-allowlisted payee | `PayeeNotAllowlisted` | 4,736,290 | [`0x1f6ba8a1…`](https://explorer-test.qday.info/tx/0x1f6ba8a1943f3e9ffd2743151c4ea083a907f6346611645f6e8339f41b644425) |
| 2 | Forged consent (third party signs) | `InvalidConsent` | 4,736,923 | [`0xb0440186…`](https://explorer-test.qday.info/tx/0xb04401869ada0c798d2f44aee69ac66a723cf8586a1ee8c40b4cef92c7327357) |
| 3 | Consent for a different setHash | `InvalidConsent` | 4,736,930 | [`0x8de47285…`](https://explorer-test.qday.info/tx/0x8de47285197653a8bc5cc7581d2289f46ea2da9b63146ac45922f352ca40c5b6) |
| 4 | Expired consent | `ConsentExpired` | 4,736,932 | [`0x1ac0d1ea…`](https://explorer-test.qday.info/tx/0x1ac0d1ea548a10a56d0e70d32569a23989776f7bb2f41942c82051427182414d) |
| 5 | maxDebit below actual debit | `ConsentDebitExceeded` | 4,736,935 | [`0x1d4d87ba…`](https://explorer-test.qday.info/tx/0x1d4d87ba28c490cb1cce3794d41e62ef29d05f132caef08a9f3639de5cb34a93) |
| 6 | Duplicate invoice in set | `DuplicateInvoice` | 4,736,942 | [`0x0f313565…`](https://explorer-test.qday.info/tx/0x0f313565305c17ed1efba33ad2d4802ac7087ece1591db86fd5ea9d2624a9e96) |
| 7 | Cancelled invoice in set | `InvoiceNotOpen` | 4,736,954 | [`0x5e6ae994…`](https://explorer-test.qday.info/tx/0x5e6ae9947e5414194077a0eb381c31ccc12624949e65d519da4eacd93bbad9d1) |
| 8 | Valid consent, zero allowance | `ERC20: transfer amount exceeds allowance` (atomic; invoices stayed Open) | 4,736,959 | [`0x82b0c8ce…`](https://explorer-test.qday.info/tx/0x82b0c8ce996944cd6bc9a74bd195e2732e755abc101d9dd2e9f4768845c107b0) |
| 9 | Agent netting over gross limit (0.24 spent + 0.20 gross > 0.40) | `SpendLimitExceeded` | 4,736,974 | [`0x866139ea…`](https://explorer-test.qday.info/tx/0x866139ea54effcc10479b07a79b9cd7b4cc27a344cbef7ff3e890fc34c17ab67) |
| 10 | Replay a settled set | `AlreadyPaid` | 4,736,979 | [`0x22a29d8e…`](https://explorer-test.qday.info/tx/0x22a29d8e9db8452241e508fb8e5f3100ecc1dff37b163c102240fa7d7801dcf2) |
| 11 | `payBatch` including a paid invoice | `AlreadyPaid` | 4,736,981 | [`0x48bc3de4…`](https://explorer-test.qday.info/tx/0x48bc3de4a66d68f21c0ac19ca0955a24503a90a740266be08701dbbd279cc800) |
| 12 | Double attestation anchor | `AttestationAlreadyAnchored` | 4,736,984 | [`0x45c8ac60…`](https://explorer-test.qday.info/tx/0x45c8ac606b5ad61b9da9dcac1a1f88eb68a4d926695cea0cac625fd734ad3c5e) |
| 13 | Register a taken merchant name | `MerchantNameTaken` | 4,736,991 | [`0xb1bdd0b0…`](https://explorer-test.qday.info/tx/0xb1bdd0b0351e8bc714d9ee5d6d9b2f29726f3040524719cfb79baccac2ee80e2) |
| 14 | `settleNet` with one invoice | `NetSetTooSmall` | 4,736,994 | [`0xc1886a4a…`](https://explorer-test.qday.info/tx/0xc1886a4a8680024bd55a5a03cd2b92bf959c79bffc604db1ec8d56ef80ddc0da) |
| 15 | Malleable consent signature (s → n−s) | `InvalidConsent` | 4,737,011 | [`0x645102a2…`](https://explorer-test.qday.info/tx/0x645102a28f1278b9f9101aa20b778d5add6bdf143d82834e1d32c19461c61ab3) |
| 16 | Revoked agent attempts netting | `AgentIsRevoked` | 4,737,016 | [`0x4f6c04b3…`](https://explorer-test.qday.info/tx/0x4f6c04b393af2d6dfe54ad9ac3e5d3e55dcd7d54d49b6f9a6ca5c93ddc66f889) |

### x402 + MCP, live

- **x402:** invoice `0x6f76d3b1…` (0.05 tUSD8, merchant name `modtdoctor`).
  `GET /api/x402/invoice/<id>` → `402` + `PAYMENT-REQUIRED` (scheme `exact`,
  `eip155:44005`, EIP-3009 requirements incl. the per-invoice nonce). Payer
  signed `ReceiveWithAuthorization` (no gas needed); `POST` with `X-PAYMENT`
  settled via the relayer: tx
  [`0xe9c4ae71…`](https://explorer-test.qday.info/tx/0xe9c4ae71c03539c42682dcd3a492a05147c26b05fa98bf8d857d02b6ae7c3c3a),
  block 4,737,102, 151,403 gas, invoice Paid; a repeat GET returns `200` with
  the on-chain receipt. Client: `examples/x402-pay.mjs`.
- **MCP:** `examples/mcp-server.mjs` (stdio) against v2 — `aevum_invoice_status`
  read the x402 invoice, `aevum_preview_net` previewed a leftover pair
  (gross 0.396 → net 0.004), `aevum_create_invoice` created invoice
  `0x971d304e…` (tx [`0x3046fe0f…`](https://explorer-test.qday.info/tx/0x3046fe0faac2ccdeee3f6b0bdf92968e8cbf3d62cba0fab489579dc5dcb8e366),
  block 4,737,079).

### Notes (honest)

- Aevum's `eth_estimateGas` badly underestimates netting/batch calls (a
  3-invoice `settleNet` estimated ~53k but needs ~200k); the first evidence
  attempts ran out of gas for that reason alone. The shipped script and the
  web app pad gas limits explicitly — only `gasUsed` is charged.
- tUSD8 is faucet-limited (FiatToken, minter-only), so evidence amounts are
  scaled to the ~2 tUSD8 the test wallets hold. The mechanisms are
  amount-independent; the forge mesh fuzzer covers larger random sets.
- Final balances after the run: AevumPayV2 0 tUSD8; deployer 0.10; buyer
  1.11 (before the x402 payment above moved 0.05 buyer → deployer).

## §H AevumPayV3 — batch creation, 128-invoice netting, sub-agent delegation, guardian kill-switch (4 Dec 2026)

AevumPayV3 is a companion contract: v1 and v2 are untouched and still live.
V3 preserves every v2 function and adds `createInvoicesBatch` (up to 128
invoices per tx), 128-invoice netting sets (v2: 32), hierarchical sub-agent
delegation (`registerSubAgent`: a sub-agent's payments debit the gross
`spent` of every ancestor, so a sub can never outspend its parent's
remaining budget; revoking or expiring any ancestor disables the subtree;
depth capped at 4), and a guardian kill-switch (`setAgentGuardian`: the
guardian can revoke instantly but can never spend or change limits).

### Deploy

| | |
|---|---|
| Contract | `0x72dd648737ded62a2bd101d4d4df9eb74319a3b4` ([explorer](https://explorer-test.qday.info/address/0x72dd648737ded62a2bd101d4d4df9eb74319a3b4)) |
| Deploy tx | [`0xff0cf259…`](https://explorer-test.qday.info/tx/0xff0cf2594fe5cc136331f0f6d896fe97f9d97ea70c26b7a2353933639c9355a0) |
| Block / gas | 4,863,145 / 5,076,024 |
| Token | `token()` → tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483`; bytecode 23,061 bytes verified on-chain |

### Tests (local, same revision)

**206 forge tests passing, 0 failing** — the 188 from §F/§G plus 18 new V3
tests: batch creation (128 invoices, guards, gas vs singles), a full
128-invoice ring settlement checked against `previewNet` balance deltas,
129-invoice rejection, sub-agent registration by owner and by parent,
limit/expiry caps, chain debiting on single/batch/netting paths, dynamic
parent exhaustion, revoke cascade, depth cap with grandchild debits, and
guardian kill-switch (kills agent + subtree, cannot spend or govern,
owner-only appointment, clearing works). Fork tests pass with
`--fork-url aevum` (11/11).

### Live delegation + guardian demo (4 Dec 2026)

Script: `examples/v3-delegation-demo.mjs`; record: `tools/v3-demo-results.json`.

| Step | Result | Tx |
|---|---|---|
| Owner registers agent (limit 0.03 tUSD8) | active, depth 0 | [`0xb11aa85e…`](https://explorer-test.qday.info/tx/0xb11aa85e4832ffdec403b908f095d65aacea59d228c807d1e8ac2f9e5ac12092) |
| Agent delegates sub-agent (limit 0.02) | `SubAgentRegistered`, depth 1, parent = agent | [`0x52f366a2…`](https://explorer-test.qday.info/tx/0x52f366a2474ef08ca604d06fabb6b91c0b9777f5ccb4ea8296334d4b154372cb) |
| Sub pays merchant invoice 0.005 | Paid; merchant +0.005; **sub spent 0.005 AND parent spent 0.005** (chain debit); chainRemaining(sub) 0.015 | [`0xc71d15df…`](https://explorer-test.qday.info/tx/0xc71d15df511b6e0e58d23e735470f9d560c0181b3563bb0836e10c2c30e227da) |
| Owner appoints guardian | `GuardianSet` | [`0xc087112a…`](https://explorer-test.qday.info/tx/0xc087112ad5a4b7db7d489919219c339ae37f5ddb04aa201319e053734e696984) |
| Guardian kill-switch | `GuardianKillSwitch`; parent revoked | [`0xac030943…`](https://explorer-test.qday.info/tx/0xac03094320b3c2521d3f20755ceada7c3e57a4664c0426423b5769dcf45f9959) |
| Sub payment attempt after kill | simulation reverts; `isAgentActive(sub)` = false; invoice still Open | (eth_call proof, block 4,863,251+) |

### Live epoch run (4–5 Dec 2026): 12,288 payments netted

Script: `examples/v3-epoch-run.mjs`; machine-readable record:
`tools/v3-epoch-results.json` (96 settlements, each with its settlement tx
and all 1,920 invoice-creation txs). 20 actor wallets ran 96 epochs; each
epoch batch-created 128 invoices (ring mesh, amounts 0.0018–0.0022 tUSD8,
every 16th payer shifted +7 for asymmetric nets), previewed the net,
collected EIP-712 capped-debit consents from every net debtor, simulated,
settled in one `settleNet` transaction, and verified the `NetSettled`
event (count = 128, gross/netMoved == preview), a Paid spot-check, and
contract balance 0 before recording.

| | |
|---|---|
| Epochs / actors | 96 / 20 |
| Payments netted | **12,288** (96 × 128) |
| Settlements | **96** |
| Gross → moved | **24.578062 → 1.632846 tUSD8 (93.36% never moved)** |
| Blocks | 4,863,413 (first settle [`0x1666540e…`](https://explorer-test.qday.info/tx/0x1666540ef6134ac11244ba6dceca5e3f6db8aefcd04936ae73522081ed7edcf8)) → 4,868,922 (last [`0x88cfbec4…`](https://explorer-test.qday.info/tx/0x88cfbec409887d0d58f38a6dad16a51aae9dc856a704ba72e8e902b5464d4ad3)) |
| Settlement gas | 910,112,997 across 96 settle txs (~9.5M per 128-set) + 1,920 batch-create txs |
| Contract balance | 0 after every settlement |

**Independent verification** (`examples/v3-verify-epoch.mjs`, re-reads every
`NetSettled` event from chain head 4,868,983): chain totals 97 settlements /
12,290 payments / gross 24,582,062 / netMoved 1,636,846 — exactly the epoch
record plus one 2-invoice SDK smoke settlement (tx `0x68b7a0b6…`, gross
4,000). Every epoch tx in the record is present on-chain
(`fileTxsMissingOnChain: []`); contract tUSD8 balance 0.

**Combined live netting (V2 + V3): 13,191 payments netted in 225
settlements** (V2: 903/129 at block 4,745,451, §G; V3 epoch: 12,288/96).
