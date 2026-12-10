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

## §I AevumPayV4 + AevumSubscriptions — approval queue, CoP skeletons, subscriptions, ERC-8004 (5 Dec 2026)

V4 is a companion pair: v1–v3 are untouched and still live. It preserves
every v3 function and adds four things a 5 Dec competitor sweep showed the
field moving toward: a **human approval queue** for agent payments above a
per-payment auto-approve limit, **Confirmation-of-Payee name skeletons** with
timelocked name changes, **recurring subscriptions** (human- and
agent-funded), and **ERC-8004 agent-identity binding**. The non-custodial
invariant is unchanged: the contracts never hold funds (balance 0 after
every flow below).

### Deploy (both source-verified on Blockscout)

| | AevumPayV4 | AevumSubscriptions |
|---|---|---|
| Contract | `0x54f2eef29193f2d0d084e02961ca350fcd96a6a2` ([explorer](https://explorer-test.qday.info/address/0x54f2eef29193f2d0d084e02961ca350fcd96a6a2)) | `0x0b28340fb62882cd0724620d4440d20ed2e18ea7` ([explorer](https://explorer-test.qday.info/address/0x0b28340fb62882cd0724620d4440d20ed2e18ea7)) |
| Deploy tx | [`0xbf17bf27…`](https://explorer-test.qday.info/tx/0xbf17bf274fe171576108bc7770aaee9a47b755d2b25401b6ea4c19e32fcb1306) | [`0x06f4d7a5…`](https://explorer-test.qday.info/tx/0x06f4d7a5a676029774d38572ff808939d4cf34a0103d08a864fb9f9c7736757b) |
| Block / gas | 4,907,796 / 5,403,573 | 4,907,800 / 1,318,229 |
| Wiring | `setSubscriptionsContract` (deployer-only, once) — [`0xa05cfe13…`](https://explorer-test.qday.info/tx/0xa05cfe13f71d33f734421c66a717ee4812ff049e1511e3e060dbd57ef93d60ef) | |

Compiler: solc 0.8.24, EVM Shanghai, viaIR, optimizer 1 run (record:
`tools/v4-deploy.json`). V4 runtime is 24,559 bytes — 17 bytes under the
EIP-170 limit; subscriptions live in the companion contract for exactly
this reason, wired through two gated hooks (`createInvoiceFor`,
`collectInvoicePayment[AsAgent]`) that only the subscriptions contract can
call.

### What V4 adds

- **Approval queue.** `setAgentAutoApproveLimit` (0 = disabled, v3
  semantics). Above the limit, every agent payment path — direct, batch,
  gasless, netting — reverts `ApprovalRequired`. The agent calls
  `requestAgentPayment` (24h TTL, one pending request per invoice+agent);
  the root owner approves (all rails re-checked at execution: limit chain,
  allowlist, expiry, invoice still open) or rejects (invoice stays open for
  a human). Guardians can kill an agent but can never approve.
- **CoP skeletons.** Merchant names are unique by confusable skeleton:
  lowercase, separators (`-_.` + space) dropped, `0→o 1→l 3→e 5→s 8→b
  @→a $→s` folded; anything outside `[a-z0-9@$_.-]` reverts. First
  registration is immediate; a name *change* is timelocked 24h
  (`registerName` → pending → `executeNameChange`, skeleton re-checked at
  execution), so a rebrand can never silently swap the payee behind a
  name. `merchantOfSkeleton` resolves any lookalike spelling to the one
  true merchant.
- **Subscriptions.** Plans (`createPlan`, min interval 60s) and
  subscriptions with optional `maxPeriods`. `collectSubscription` is
  permissionless and atomic: it creates that period's invoice and pays it
  in the same tx. Missed periods are forgiven, never stacked — a keeper
  can only collect the current period. Agent-funded subscriptions debit
  the agent chain gross, exactly like a direct agent payment.
- **ERC-8004 identity.** `setAgentIdentity` binds an agent key to an
  IdentityRegistry entry (registry + agentId); `agentIdentityOf` reads it
  back. The demo agent is registered live (below).

### Tests (local, same revision)

**255 tests passing, 0 failing**: 244 forge tests (8 suites) + 11 fork
tests against the real tUSD8 (`--fork-url aevum`). The 49 new V4 tests
cover the approval lifecycle (auto/queue/approve/reject/cancel/expire,
approve-after-revoke/paid-elsewhere/allowlist-removed, batch+netting+
gasless over-limit reverts, sub-agent requests approved by the root
owner), CoP (14 lookalike spellings refused, invalid-character names,
timelock execution + skeleton re-check, skeleton grab during timelock),
subscriptions (3-period collect, missed-period forgiveness, cancel/
deactivate/maxPeriods paths, agent-funded chain debit), identity binding,
and the gated-hook access control. Attack-named tests (`test_attack_*`)
assert the named revert for each misuse; §F/§G remain the live mined
attack evidence (33 refused txs on V1/V2). A larger live V4 campaign is
scripted in `examples/v4-attack-campaign.mjs` and was not run to
completion in this pass — no campaign numbers are claimed here.

### Live V4 flows (5 Dec 2026, blocks 4,909,048–4,909,419)

Script: `examples/v4-evidence.mjs`; record: `tools/v4-testnet-results.json`.
Every tx was simulated before broadcast and verified from receipts, events,
and state reads. Independent re-reads after the run confirm: agent
`v4-helper` spent 11,000 (auto-limit 2,000), name `modtdoctor` live with
`modtdoctor-pay` pending, identity bound (registry `0x0F38…83f`, id 9),
requests #1 Approved / #2 Rejected / #3 Approved, V4 balance 0.

| Flow | Result | Tx |
|---|---|---|
| Register name `modtdoctor` | skeleton resolves lookalike `m0dtd0ct0r` → merchant | [`0x18ef2215…`](https://explorer-test.qday.info/tx/0x18ef2215a6cabfcd74de33fd3796719caae9d24ccff41466beac461321b892dd) |
| Request name change → `modtdoctor-pay` | pending, executeAfter 1796527997; old name still live (execution after 24h proven by forge warp tests) | [`0xe05fd72d…`](https://explorer-test.qday.info/tx/0xe05fd72d3ec14a02accc0e9d5aec73760fb302d9245746a44a9a91d0f8aad23f) |
| Agent pays 0.001 under auto-limit | Paid instantly, no queue | [`0xf8b0a085…`](https://explorer-test.qday.info/tx/0xf8b0a08504812bc29cbe878d91870054bcd3d1ee4a36cc43a2ea2678ec8d7378) |
| Agent queues 0.005 → owner approves | request #1 → Paid; agent spent 6,000 gross | [req `0xd06d6e86…`](https://explorer-test.qday.info/tx/0xd06d6e86bc76aeaf7133a7a3aebe28449936c1d1cb8cfcc10874a68c45f0f133) · [approve `0x5d76062f…`](https://explorer-test.qday.info/tx/0x5d76062fd45138f4e2136ea8e93b5683330f09f2ae70a4d8142bc8fd6cf02a00) |
| Agent queues 0.004 → owner rejects → human pays | request #2 Rejected; invoice stayed open; human `pay` settled it | [`0xe075527b…`](https://explorer-test.qday.info/tx/0xe075527bea5189140f9c8255d7154a7fbdd253e13deb6168e1224b48030c81bc) |
| Sub-agent queues 0.003 → root owner approves | request #3 → Paid; sub spent 3,000, parent chain-debited to 9,000 | invoice `0xec98bee7…` |
| ERC-8004 register + bind | identityId **9** on registry `0x0F384d4A…`; `agentIdentityOf` readback matches; tokenURI → `examples/agent-registration.json` | [register `0x0425ca87…`](https://explorer-test.qday.info/tx/0x0425ca87ffde0d80d8fddd12c502da2f63fee890eb60a9dfcca0e03954e6fd6b) · [bind `0x0715f0a0…`](https://explorer-test.qday.info/tx/0x0715f0a02777b76f4b19026e4bfd9d9c7a6366d34a96e19eb8884b3f21811d13) |
| Human subscription, 3 periods × 0.003 | plan #1 / sub #1; each collect created+paid its invoice; sub completed (active=false) | [p1 `0x55590a16…`](https://explorer-test.qday.info/tx/0x55590a16a4407a47dc1c335fed039f94c15355b286533353bc994c9222b94ebd) · [p2 `0x053deff8…`](https://explorer-test.qday.info/tx/0x053deff881dd50bf0cf8bd3a09ab84509f249e7ba9542d7088f6aad771644528) · [p3 `0xc1844c5a…`](https://explorer-test.qday.info/tx/0xc1844c5a3209da7b567762b124b771fe42fd1f285ea9bc347db59f8b3c4e75cc) |
| Refund subscription period 2 | merchant refunded period-2 invoice | [`0x7bdc9439…`](https://explorer-test.qday.info/tx/0x7bdc94393616691b964ffe0a2c2a3dba8057ddadde8a53e4e36db6c04a66508c) |
| Agent-funded subscription, 2 × 0.001 | plan #2 / sub #2; collects debited agent chain (spent → 11,000) | [p1 `0xe824a94a…`](https://explorer-test.qday.info/tx/0xe824a94ad9de04b754edc711eb6f1a22a809e0bd0f097b21abef093ac2049382) · [p2 `0x02a6174c…`](https://explorer-test.qday.info/tx/0x02a6174c55dba70cea717ee952c5ae52834c6a8adb194bd32a57d298e636edaa) |
| Gasless pay on V4 (EIP-3009) | relayer settled; payer spent no gas | [`0xec9f79e0…`](https://explorer-test.qday.info/tx/0xec9f79e0df19dc70464210054499b96576e03903cc5dc96c69863050b7636c36) |
| Zero-move netting cycle on V4 | 3 invoices, gross 3,000 → netMoved 0 | [`0x93e8cfd9…`](https://explorer-test.qday.info/tx/0x93e8cfd9dd42b1e9cd2e3ddfffba82920e1e877baee8913b3126f5c820b6e8ee) |

### Live V4 epoch run (5 Dec 2026): 8,192 payments netted

Script: `examples/v4-epoch-run.mjs`; record: `tools/v4-epoch-results.json`
(64 settlements, each with its settlement tx and all batch-create txs).
Same protocol as §H: 20 actors, 128-invoice ring sets, EIP-712 capped
consents from every net debtor, simulate-before-broadcast, per-set
`NetSettled` verification (count = 128, gross/netMoved == preview), Paid
spot-checks, and contract balance 0 before recording.

| | |
|---|---|
| Epochs / actors | 64 / 20 |
| Payments netted | **8,192** (64 × 128) |
| Settlements | **64** |
| Gross → moved | **16.385846 → 1.088159 tUSD8 (93.36% never moved)** |
| Blocks | 4,908,701 (first settle) → 4,911,213 (last settle) |
| Contract balance | 0 after every settlement |

**Independent verification** (`examples/v4-verify-epoch.mjs`, re-reads
every `NetSettled` event from chain head 4,912,631): chain totals 65
settlements / 8,195 payments / gross 16,388,846 / netMoved 1,088,159 —
exactly the epoch record plus the 3-invoice zero-move evidence cycle
above (gross 3,000, net 0). Every epoch tx in the record is present
on-chain (`fileTxsMissingOnChain: []`); contract tUSD8 balance 0.

**Combined live netting (V2 + V3 + V4): 21,383 payments netted in 289
settlements** (V2: 903/129, §G; V3 epoch: 12,288/96, §H; V4 epoch:
8,192/64) — all re-verifiable from `NetSettled` events, all non-custodial.

### Epoch-2 addendum (10–11 Dec 2026)

A second, larger V4 netting epoch ran 10 Dec ~07:52 WIB → 11 Dec
03:15 WIB against the same AevumPayV4 contract (no redeploy): two
disjoint 10-actor groups, 128 invoices per settlement (the
contract's `MAX_NET_SET`), every settlement simulated before
broadcast and verified from its `NetSettled` event + `isPaid`
spot-check + custody-zero check.

- **Epoch-2: 558,720 payments settled in 4,365 settlements**
  (g0: 2,152 sets / 275,456; g1: 2,213 sets / 283,264).
  Gross 1,117,438,953 units (1,117.439 tUSD8) → netMoved
  19,231,521 units (19.232 tUSD8): **98.28% of value never moved**.
- Blocks 5,324,749 → 5,362,335. Sample txs: first
  `0x03930425b0b2006f7919db71d1512beebeb8288aa48c65c435bdeb371417bba9`,
  last `0xa78f1bad0ca5a3c9754222ed4757ca6bd01271cf703a185b4effd395fa70f746`.
  Per-set receipts: `tools/v4-epoch2-g0-results.json`,
  `tools/v4-epoch2-g1-results.json`.
- **Independent verification** (`examples/v4-verify-epoch2.mjs`,
  re-reads every `NetSettled` event from chain, blocks
  5,324,600 → 5,362,335): chain window 4,370 settlements /
  558,733 payments; epoch-2 files 4,365 / 558,720 — the
  5-settlement / 13-payment difference is foreign small
  settlements from `0x66dc9149…` in the same window (§J campaign
  activity), not epoch-2 sets. Every epoch-2 tx present on-chain,
  per-tx mismatches 0, contract tUSD8 balance 0, sampled
  invoices Paid 18/18.

**Combined live netting (V2 + V3 + V4 + epoch-2): 580,103 payments
netted in 4,654 settlements** — all re-verifiable from
`NetSettled` events, all non-custodial.

## §J — V4 live attack campaign (10 Dec 2026): 215/215 attacks refused on-chain

Script: `examples/v4-attack-campaign.mjs`; record: `tools/v4-attack-results.json`.
Every attack below was broadcast as a real transaction against AevumPayV4
`0x54f2eef29193f2d0d084e02961ca350fcd96a6a2` and AevumSubscriptions `0x0b28340fb62882cd0724620d4440d20ed2e18ea7` on
chain 44005, after an `eth_call` simulation captured the expected revert.
Each attack mined with status 0 (reverted); 324 genuine
control transactions interleaved in the same run (honest pays, approvals,
settlements, collects) all succeeded, and the contract tUSD8 balance was 0
at the end of the run. Revert errors below were decoded by replaying each
attack transaction at block−1 against the deployed bytecode; receipts were
independently re-read (215/215 confirmed status 0).

The campaign ran to completion on the final pass of 10 Dec after several
partial passes were aborted by harness issues (restart-state assumptions, a
variable-name typo, a 4-second expiry race, one VM restart). Every attack
mined in those partial passes also reverted (run5: 37, run6: 104, run8: 138, run9: 104, run10: 196, run11: 81, run12: 76 —
736 further refused attack transactions, records kept beside the
final one); no attack succeeded in any pass. Two script expectations were
corrected against the contract source during the day, not the contract:
owner-or-agent approval cancellation is by design (fail-safe), and the
agent spend limit binds at subscription collect time, atomically.

| | |
|---|---|
| Attacks refused (final run) | **215/215** |
| Genuine controls succeeded | **324** |
| Categories | approval 41 · cop 39 · core 26 · agent 25 · subs 25 · netting 22 · batch 11 · delegation 6 · gasless 5 · wiring 5 · guardian 4 · attest 4 · identity 2 |
| Blocks | 5,335,834 → 5,337,924 |
| Contract balance after run | 0 tUSD8 |

### approval — 41 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 106 | set auto limit by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x1b65fd67…`](https://explorer-test.qday.info/tx/0x1b65fd6747ed2f31f36589d30d1810c21a265f2d0406ba178279eba3a6b140be) |
| 107 | set auto limit by guardian | `NotAgentOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xa27242e1…`](https://explorer-test.qday.info/tx/0xa27242e17e8c059c64de07c9d045c9b2e7dbac3b0ddddf5964702e7b37df6100) |
| 108 | direct pay above auto limit 2001 | `ApprovalRequired(0x68e71434413839d4fb0dfdfe7535827056e8c5a9260e6c49d2d44f248821adf3, 2001, 2000)` | [`0xd0dfa99f…`](https://explorer-test.qday.info/tx/0xd0dfa99f930e67fb9a58524d042756188c7790c3c5f51d37bfcf82533e632cab) |
| 109 | direct pay above auto limit 3000 | `ApprovalRequired(0x546da3bb8a479ba92bb6444f7f38b5fe65b9ae5bc4d2f4c10195830ed85dce9d, 3000, 2000)` | [`0x5d797066…`](https://explorer-test.qday.info/tx/0x5d7970665bbaacce67a0b09fe505e2d767d86c4ec207ba7ff22d0bf7909fde46) |
| 110 | direct pay above auto limit 5000 | `ApprovalRequired(0x36f53e578bcb0cf60e256717d1efd8b6d3feb1472eb4c27b901e7e33e6edf839, 5000, 2000)` | [`0xca77527f…`](https://explorer-test.qday.info/tx/0xca77527f4b913a0f011658f9b037652eb29e515af4d7224b041b57be532ced3f) |
| 111 | direct pay above auto limit 10000 | `ApprovalRequired(0xaa5fc06bc64d0820a15de3ad38d999a476447c4c9fcf360e2a96ef06d91678b8, 10000, 2000)` | [`0xd084e21d…`](https://explorer-test.qday.info/tx/0xd084e21d46f5783a70b12ff8121dc2e43d03dccad8c4f69a22eaa1b502091661) |
| 112 | direct pay above auto limit 49999 | `ApprovalRequired(0x90eb6541b73c42b4eeea4bd10c40a58c3cd3b875ff4945e404e338cade0c0bdc, 49999, 2000)` | [`0x1590a5f8…`](https://explorer-test.qday.info/tx/0x1590a5f840506773d8511b4f38b97d881869175d3a813c2ba2b3b3323ec06344) |
| 113 | batch with one over-limit invoice | `ApprovalRequired(0xfae4728e054f3285a5c9232c3a62f6d64d3314625c9d88be3552fcf89b8db1af, 5000, 2000)` | [`0x6f2cb4f4…`](https://explorer-test.qday.info/tx/0x6f2cb4f428cb0cccc77e563154ec2494e45aa008689c0671ceb6b65ac13284fc) |
| 114 | batch over-limit first | `ApprovalRequired(0xfae4728e054f3285a5c9232c3a62f6d64d3314625c9d88be3552fcf89b8db1af, 5000, 2000)` | [`0xe26ad8b9…`](https://explorer-test.qday.info/tx/0xe26ad8b977402efc765c0d21826d0fa1d0f3c7747fa6cf88301099b2a77b97e3) |
| 115 | request by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x55fef833…`](https://explorer-test.qday.info/tx/0x55fef8333e37e345aa5677c13b94497436798be1be04eeb92de0ae386747797d) |
| 116 | request by owner (not agent) | `NotAgentOwner(0x31a8dbf0a06F9eCBF69FFc45D4A3108fF095b11B, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x8925ee05…`](https://explorer-test.qday.info/tx/0x8925ee05aa754f9471aff888018a252b8517d38406b7429ccb82a190c685d451) |
| 117 | request nonexistent invoice | `InvoiceNotFound` | [`0x6dd90cf4…`](https://explorer-test.qday.info/tx/0x6dd90cf49bf8bfedbe6aec6bdf07c9e41eee356210ee121d2afd9064f73616f4) |
| 118 | duplicate pending request | `ApprovalAlreadyPending(0x709288b6ccb12914a812a79875be04e9d8b1b9b52f86ee92f9d3fe2595297f04, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x42f61309…`](https://explorer-test.qday.info/tx/0x42f613092959de73e10498ed1a4d2d6bb6de7782cfcb92b8a45ea6b0fb9511f7) |
| 119 | approve by stranger | `NotRequestOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 18)` | [`0x74482a55…`](https://explorer-test.qday.info/tx/0x74482a55372fdcf6bcfe4ee3ed5f0a13bc81a876f165938f1b84dc30a6d9d1bd) |
| 120 | approve by guardian | `NotRequestOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 18)` | [`0xa0915037…`](https://explorer-test.qday.info/tx/0xa09150377e77a1dd9e464b8d24bcc406cb71b63560ddce2f9a838004ac5b0524) |
| 121 | approve by agent itself | `NotRequestOwner(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 18)` | [`0x6f155396…`](https://explorer-test.qday.info/tx/0x6f15539655e8558e34c14c017984c3a3557ca0f040f2a76aa5da2b3bc4200099) |
| 122 | reject by stranger | `NotRequestOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 18)` | [`0x5c7cd4c9…`](https://explorer-test.qday.info/tx/0x5c7cd4c93bb521112ccebcb3f77d3e3265d5a8d145636ec9a98719b0a2340a40) |
| 123 | cancel by stranger | `NotRequestOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 18)` | [`0xd0564f89…`](https://explorer-test.qday.info/tx/0xd0564f891d238a6551e6012716d3331874bb2254a15c7e5c1c13e27e1a12ca68) |
| 124 | approve nonexistent request | `ApprovalNotFound(999999)` | [`0xda90ac8c…`](https://explorer-test.qday.info/tx/0xda90ac8c333c2bf98e0f76171df4412d1010dbf57b88bdede67df004ecea11f6) |
| 125 | reject nonexistent request | `ApprovalNotFound(999999)` | [`0x1cd2c799…`](https://explorer-test.qday.info/tx/0x1cd2c799a0bcccfd42bac3e29d0006ed675b27480c0deffad42103f8eb38e175) |
| 126 | double approve | `ApprovalNotPending(18)` | [`0x508fd2ac…`](https://explorer-test.qday.info/tx/0x508fd2ac5b4efeac2367c7da904c747d11e249f910b62d691cc78de186f73d18) |
| 127 | reject after approve | `ApprovalNotPending(18)` | [`0x7670081f…`](https://explorer-test.qday.info/tx/0x7670081fd264e7ce254ab73edd4406df84ab15004900f4fe8fa5a4eaa8da48cd) |
| 128 | cancel after approve | `ApprovalNotPending(18)` | [`0x7200e5da…`](https://explorer-test.qday.info/tx/0x7200e5da488ae22a2fded52753b50b8550cba1cc14ea2c7d947fb130632ec2d8) |
| 129 | request for paid invoice | `AlreadyPaid(0x709288b6ccb12914a812a79875be04e9d8b1b9b52f86ee92f9d3fe2595297f04)` | [`0x018a83c4…`](https://explorer-test.qday.info/tx/0x018a83c41adbbc3276b453028a648693707dfbc7a0d6228cfe5d2dc17ab07ac5) |
| 130 | approve after paid elsewhere | `AlreadyPaid(0xcb918d40fb2671174b0d37ee445d25a710be5043ea1a3bbbd1bd720e001caa39)` | [`0xeb009d7d…`](https://explorer-test.qday.info/tx/0xeb009d7d275f83f01efca2cdba0729063de1aff0d21c90b736a86b24e246e983) |
| 131 | approve after invoice cancelled | `InvoiceNotOpen(0x46967e04e69be4e3fb098e8210378d361030904a0f230486dce8978268a8c184)` | [`0xd5112723…`](https://explorer-test.qday.info/tx/0xd51127237eecc009492a119a4748ba69dbf744a6372db1de91afae7f5b6f97b6) |
| 132 | approve after allowlist removed | `PayeeNotAllowlisted(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0xBdEb585CD2c176288681BaedB3e8f6c32AaBAc61)` | [`0x6642876e…`](https://explorer-test.qday.info/tx/0x6642876e6eb167a858ec1ad78448907880c8092e80a5425370532690f2fde386) |
| 133 | approve after revoke | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x65d4e9f8…`](https://explorer-test.qday.info/tx/0x65d4e9f8fd18901d5e1369f9df4851cfb2d38124a85d0fae8be83706967a50bc) |
| 134 | request by revoked agent | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x1d8b584f…`](https://explorer-test.qday.info/tx/0x1d8b584fa916d75039eecf1d3d4de7ec377913abbb8789d9cfaada68fc59461b) |
| 135 | gasless agent pay above auto limit | `ApprovalRequired(0x056acda21690dc27ee6a63e53ca40bc17b6d0dc8ac181f3452a059a9802dfd98, 5000, 2000)` | [`0x6522e834…`](https://explorer-test.qday.info/tx/0x6522e834b5ee0ebf24ee4ca24bd2f44bdecdd8ff209c289a4e2fab9374f63b21) |
| 136 | agent netting with over-limit entry | `ApprovalRequired(0xc31fda7f0692581512a37c032a4f14abafc2b45f7266df531c6a0a5ca05d3ab4, 5000, 2000)` | [`0xf3d2c727…`](https://explorer-test.qday.info/tx/0xf3d2c727bd7ce254c2212f1b4b0009a06644d60ea5bf3efde433e91c9c41918a) |
| 137 | request above chain limit | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0, 50000, 60000)` | [`0xf96d3385…`](https://explorer-test.qday.info/tx/0xf96d3385d89583353c9d785a61931032451f14e955f116006ddc6e70597f470a) |
| 138 | approve owner-cancelled request | `ApprovalNotPending(23)` | [`0xf1bf1b57…`](https://explorer-test.qday.info/tx/0xf1bf1b57a4cb22ded1b989ed51bf8ac83e553b27a0a179d950ede2a51872202e) |
| 139 | agent cancels already-cancelled request | `ApprovalNotPending(23)` | [`0x83298a62…`](https://explorer-test.qday.info/tx/0x83298a62e3bd403d710b35999f140b49df39d4778cff2fbe2e687f6cca9049e0) |
| 140 | approve with zero owner allowance | `Error(ERC20: transfer amount exceeds allowance)` | [`0xcca8d0d8…`](https://explorer-test.qday.info/tx/0xcca8d0d8b774508cb7f5ad2085ef7eb7c11f4ded4ce8d498e7ae3e53d3d7e20e) |
| 141 | approve cancelled request | `ApprovalNotPending(24)` | [`0xbf61b094…`](https://explorer-test.qday.info/tx/0xbf61b094d9343cd56e9101dbd6a7c01fecb16c78e9a2dfd7fad40e9954a0cde3) |
| 142 | reject cancelled request | `ApprovalNotPending(24)` | [`0xe00c290c…`](https://explorer-test.qday.info/tx/0xe00c290c5a92981cabf0c2b6cbec201008a6cd087a1e62524674474ea815a949) |
| 143 | direct pay above auto limit (2) 2100 | `ApprovalRequired(0xe615899ff2643cd60aa066f83e9d369af0215dbd5714822ff6dc7f245a8de276, 2100, 2000)` | [`0x271816da…`](https://explorer-test.qday.info/tx/0x271816dabb46c3a10390041d79723ea66c40529190fd9c35e408bca309712a08) |
| 144 | direct pay above auto limit (2) 2500 | `ApprovalRequired(0xa540b1cfaa0050de8ad6a205e1f60c06e022e7a9607509b30f0276ff8ac1aa1c, 2500, 2000)` | [`0x718f5926…`](https://explorer-test.qday.info/tx/0x718f5926c5ae0a90bdcfd94370b7a184e17763124def0a6243449b9051e47f6b) |
| 145 | direct pay above auto limit (2) 4999 | `ApprovalRequired(0xd528eed71251e923175b1d943a03f778fe233d83a09048c59e352b32124bf419, 4999, 2000)` | [`0xe79aa93d…`](https://explorer-test.qday.info/tx/0xe79aa93d40a22d04afa5ba3f8a489073b77f70daa81abf243c0e8913595c9a5e) |
| 146 | approve sub request by parent agent key | `NotRequestOwner(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 25)` | [`0xe98761f1…`](https://explorer-test.qday.info/tx/0xe98761f1b50d84a6953a85e0e265d4ebceb910e4464872fdb03963efc71431a9) |

### cop — 39 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 1 | lookalike name "m0dtd0ctor" | `NameSkeletonTaken` | [`0xc12b3f45…`](https://explorer-test.qday.info/tx/0xc12b3f458d031fb2df784545b1bcaa80f99375f7523becc1a01bdb36f528e893) |
| 2 | lookalike name "modtd0ctor" | `NameSkeletonTaken` | [`0x8cdffdc8…`](https://explorer-test.qday.info/tx/0x8cdffdc8fae8fcba5bbd8a957a587b9a7d085ddc87dcd3dceb5a7b928bdba126) |
| 3 | lookalike name "modtdoct0r" | `NameSkeletonTaken` | [`0x286e7f87…`](https://explorer-test.qday.info/tx/0x286e7f8711846806bb5d5f471cd29cd202e35667ee61c136886d309831ebe24f) |
| 4 | lookalike name "MODTDOCTOR" | `NameSkeletonTaken` | [`0x17b8ee88…`](https://explorer-test.qday.info/tx/0x17b8ee88ee4f94b4f5f95cb033e442190d4dfa380827ac394530272ce21a9ea8) |
| 5 | lookalike name "ModtDoctor" | `NameSkeletonTaken` | [`0x14554134…`](https://explorer-test.qday.info/tx/0x145541348171a0d270f7702a5dd99945f77b3dfdcb12e61c6845d54566c69819) |
| 6 | lookalike name "modt-doctor" | `NameSkeletonTaken` | [`0x7f10684d…`](https://explorer-test.qday.info/tx/0x7f10684d78e00dee856ab1e5f1c88c3406f207b35b81ad03cfbfe5b18b743232) |
| 7 | lookalike name "modt_doctor" | `NameSkeletonTaken` | [`0xbfcaf3d2…`](https://explorer-test.qday.info/tx/0xbfcaf3d2bf36249509e5f049c50252f14078ddb41a4268b6b8ca88603d52ec7f) |
| 8 | lookalike name "modt.doctor" | `NameSkeletonTaken` | [`0xdae6eeda…`](https://explorer-test.qday.info/tx/0xdae6eeda9fd45ae597b90c19242e27870053ac43447380dbd3ad6b1ba485d991) |
| 9 | lookalike name "modt doctor" | `NameSkeletonTaken` | [`0x307b442e…`](https://explorer-test.qday.info/tx/0x307b442eac8281bfcb3309e5ce0f512d56873f16571b902cceaf3409a7a3a2aa) |
| 10 | lookalike name "m0dtd0ct0r" | `NameSkeletonTaken` | [`0x48b083f6…`](https://explorer-test.qday.info/tx/0x48b083f61d0c403e239e91ba962f485dad3c7f16d9a71456ce1c930a70ec4e7a) |
| 11 | lookalike name "modtd0ct0r" | `NameSkeletonTaken` | [`0x3ba90672…`](https://explorer-test.qday.info/tx/0x3ba90672cdfeff73522fafc668344630f0cf10e9ad83d7234649a70112c09e13) |
| 12 | lookalike name "m0dtdoct0r" | `NameSkeletonTaken` | [`0x463086a7…`](https://explorer-test.qday.info/tx/0x463086a71992d012cfdf65cbbbc2bf729a248fa411fcef8fda0a856544833d89) |
| 13 | lookalike name "modtdoctor-" | `NameSkeletonTaken` | [`0xca2ef6a1…`](https://explorer-test.qday.info/tx/0xca2ef6a104b86150bc6048b4aa288cc2c31a0bae2fcea3d67c2e218f47f34c12) |
| 14 | lookalike name "-modtdoctor" | `NameSkeletonTaken` | [`0x2be762f4…`](https://explorer-test.qday.info/tx/0x2be762f4e0b66ff6e8763498d7c422fa5697f4bccdaa915e1f4e4600980a0f50) |
| 15 | lookalike name "modtdoctor." | `NameSkeletonTaken` | [`0x9dfabdad…`](https://explorer-test.qday.info/tx/0x9dfabdad4e69f9993cc6aebd754109abe9c64394f4e76666d7fa9f93b23cda37) |
| 16 | lookalike name "modt..doctor" | `NameSkeletonTaken` | [`0x45a0a8b9…`](https://explorer-test.qday.info/tx/0x45a0a8b90e0950cc2f3c6bad9b67f72cc20eb43e9b2996fc12a682d0bf513672) |
| 17 | lookalike name "modtdoctor__" | `NameSkeletonTaken` | [`0xb509a7eb…`](https://explorer-test.qday.info/tx/0xb509a7ebd0d59e112c0b5e19ae8d858d4b08016b448dbd1cd309b5ccf7b11c82) |
| 18 | lookalike name "MODTDOCT0R" | `NameSkeletonTaken` | [`0xe91f3eab…`](https://explorer-test.qday.info/tx/0xe91f3eab7f05251dc486f08590743091ccbf897487bad89776487a54010386ff) |
| 19 | lookalike name "modtdoctoR" | `NameSkeletonTaken` | [`0xb9a12389…`](https://explorer-test.qday.info/tx/0xb9a1238927b175e27307c133fab4d52f9f605be0a81648b8b1c8bbeb11b87039) |
| 20 | lookalike name "m0dt-d0ct0r" | `NameSkeletonTaken` | [`0x52a71a60…`](https://explorer-test.qday.info/tx/0x52a71a605a2033716c3c5b5312c1dcd881534a26c7a6df2c83bfacb5e14461ab) |
| 21 | exact name taken | `MerchantNameTaken` | [`0x2775b2df…`](https://explorer-test.qday.info/tx/0x2775b2df4146c88a89a7b4b8e4da6543dce9f3f65109b4b802d6433f88175d3a) |
| 22 | invalid name chars "acme!" | `InvalidNameCharacter` | [`0xee5b5a7f…`](https://explorer-test.qday.info/tx/0xee5b5a7febbbdbebf14de246363962df7b623aee6604a3be90e8f7c352bfa7aa) |
| 23 | invalid name chars "acme#pay" | `InvalidNameCharacter` | [`0x4d705a10…`](https://explorer-test.qday.info/tx/0x4d705a10ffed39324e116484c455ac013b8c48e60ac78f97f22f2176cda8df2f) |
| 24 | invalid name chars "---" | `InvalidNameCharacter` | [`0xbde5bb1f…`](https://explorer-test.qday.info/tx/0xbde5bb1f079b70c10a9fb4f7854345eaf95dc25e06580e427f8236181401fdc9) |
| 25 | invalid name chars "..." | `InvalidNameCharacter` | [`0x3007c099…`](https://explorer-test.qday.info/tx/0x3007c099c7feba5691675bfab404a7ac5bb5a1af5fd6b786d47a851c217ef203) |
| 26 | invalid name chars "___" | `InvalidNameCharacter` | [`0x686277ec…`](https://explorer-test.qday.info/tx/0x686277ecb8978653c6ce27cd088dd1da5cff95bca8b8056a79a032415e8dbcb7) |
| 27 | invalid name chars "acme~pay" | `InvalidNameCharacter` | [`0x810760fa…`](https://explorer-test.qday.info/tx/0x810760fa9c3e4d21bcd5444a7991d1c84d199841c885a8802897f79d3fb50fe2) |
| 28 | invalid name chars "acme/pay" | `InvalidNameCharacter` | [`0x66afa498…`](https://explorer-test.qday.info/tx/0x66afa498b8c493e62da5303b273d385a9cb190337d644b5e9e9decb8b338092c) |
| 29 | invalid name chars "acmé-pay" | `InvalidNameCharacter` | [`0x60f25d3e…`](https://explorer-test.qday.info/tx/0x60f25d3e1103c50e07726c46bf84f8e6a5ed3e71a32c1f63400c9b00bd6aa890) |
| 30 | empty name | `EmptyName` | [`0xf03c9d70…`](https://explorer-test.qday.info/tx/0xf03c9d7056018d20b31cd76b6c7696ae7ad5055b91541ebea48baca10a5ae252) |
| 31 | 33-byte name | `InvalidNameLength` | [`0x5cccdc6d…`](https://explorer-test.qday.info/tx/0x5cccdc6d938f78d33fb31bde18b3bc5d45b8d21f6466dabd6d2e19c10df8d9b0) |
| 32 | execute change with none pending | `NoPendingNameChange` | [`0x6a922b47…`](https://explorer-test.qday.info/tx/0x6a922b47aca550d6f4b84536334ab424e9acbbb8b60523bde9b7b9f51cc83e82) |
| 33 | execute name change with none pending (after execution) | `NoPendingNameChange` | [`0xbb6b14f8…`](https://explorer-test.qday.info/tx/0xbb6b14f89aa7e270e1571d3f2ad02967c2efd7feba31f174ca9852743f601e59) |
| 34 | execute name change again (still none pending) | `NoPendingNameChange` | [`0xa2957d70…`](https://explorer-test.qday.info/tx/0xa2957d703635e900a8cad0d2046b27f6adc310a64ebcbf8c4984c511e8f5e1c1) |
| 35 | register taken globex by stranger2 | `MerchantNameTaken` | [`0x2f9dbd51…`](https://explorer-test.qday.info/tx/0x2f9dbd51350477334f1941c63da6fff5131b4d4fd1954549812a53822d7b8550) |
| 36 | change to taken skeleton gl0bex | `NameSkeletonTaken` | [`0xcaafa9e2…`](https://explorer-test.qday.info/tx/0xcaafa9e2aa801022b330b401ea54977f9b308bef869a9102176d6dc92a4965cf) |
| 37 | change to taken exact globex | `MerchantNameTaken` | [`0xef7b9acd…`](https://explorer-test.qday.info/tx/0xef7b9acdc2bd6d6eb26a24c9fc7f55646bee2559288d7cdcc3d321e4007508b3) |
| 38 | execute change after skeleton grabbed | `NameChangeNotReady(1796956221)` | [`0x398cbc55…`](https://explorer-test.qday.info/tx/0x398cbc55f4464606a0c59ca8fd30188eeb611876360275d122a8ef089b7ed468) |
| 39 | stranger executes merchant2 change | `NoPendingNameChange` | [`0x5a4d02a3…`](https://explorer-test.qday.info/tx/0x5a4d02a32784549b2906924cb72423ab4b684f06127935e53ed74cd24a52d2a6) |

### core — 26 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 40 | pay wrong amount +1 | `AmountMismatch(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6, 5000, 5001)` | [`0xd7b02413…`](https://explorer-test.qday.info/tx/0xd7b02413248bf9f782f2e2019befa9b0a0928cad0bd6d51b39e29b0de5933551) |
| 41 | pay wrong amount -1 | `AmountMismatch(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6, 5000, 4999)` | [`0x323b0317…`](https://explorer-test.qday.info/tx/0x323b0317dadb257a7c8e2da899dbcb941df63eab3624a383ef7bade9326be7b4) |
| 42 | pay zero amount | `AmountMismatch(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6, 5000, 0)` | [`0xdb355910…`](https://explorer-test.qday.info/tx/0xdb3559105889e2f66991f5a6ce7181c5b96dbaaa69a224816ceaa30a6acb12eb) |
| 43 | pay double amount | `AmountMismatch(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6, 5000, 10000)` | [`0xec72f001…`](https://explorer-test.qday.info/tx/0xec72f001569d64ac404337f37cc3a5b3538adf508c7b1282295e65fc45d7d868) |
| 44 | pay nonexistent invoice | `InvoiceNotFound` | [`0xcf20c980…`](https://explorer-test.qday.info/tx/0xcf20c980a1cfba2d08b64d3aad2cf55d8659ea024dc5c166425431a0fe357dfe) |
| 45 | refund unpaid invoice | `NotPaid(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6)` | [`0x934c6c2a…`](https://explorer-test.qday.info/tx/0x934c6c2ae1fc68ac5ceec98036a112726c3cf7c8d03d9a3e14cc81c1d120c3d0) |
| 46 | refund by stranger | `NotCreator(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0x032f725e…`](https://explorer-test.qday.info/tx/0x032f725e6080bf4287e5b1d8a614a36eaf347165f6a1bdb82dea909f35914369) |
| 47 | cancel by stranger | `NotCreator(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0x96487121…`](https://explorer-test.qday.info/tx/0x964871213ca204d5474e8d366a769d72f855229c5ba7bddf483dafda6a957125) |
| 48 | double pay | `AlreadyPaid(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6)` | [`0x22476506…`](https://explorer-test.qday.info/tx/0x2247650680f2027c2f640b1bf57461fb55f90fd1c92bf2f2832c542553b6cb02) |
| 49 | cancel paid invoice | `InvoiceNotOpen(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6)` | [`0x6a21496f…`](https://explorer-test.qday.info/tx/0x6a21496f606a8f688fcd9b07b3dbff1fe049811bcdcd4d34c90497718543028b) |
| 50 | double refund | `NotPaid(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6)` | [`0xfb79e1bc…`](https://explorer-test.qday.info/tx/0xfb79e1bcf8f522d09301a85764ff86a12327ec494ff5e24d8801a0a6ecec1f74) |
| 51 | pay refunded invoice | `InvoiceNotOpen(0xbd4ec18b48369a61aba705567975c6311770d6c63d3f44b4213d36608b2914a6)` | [`0x17a8765f…`](https://explorer-test.qday.info/tx/0x17a8765f38ca51bf27b8007a6b449da56666f1c82158d2c8782da7f7467e5eed) |
| 52 | pay cancelled invoice | `InvoiceNotOpen(0x9fa00b147a3f4a56c0cd9792cf7ac9254a748e2f43f7fdfbca431021133cc4ac)` | [`0x22508e09…`](https://explorer-test.qday.info/tx/0x22508e095c5be8a03626d5d0851acbb59343009b983a50a2cca10ea0a0f333a2) |
| 53 | cancel cancelled invoice | `InvoiceNotOpen(0x9fa00b147a3f4a56c0cd9792cf7ac9254a748e2f43f7fdfbca431021133cc4ac)` | [`0xeea1a678…`](https://explorer-test.qday.info/tx/0xeea1a6780641e07f8da5cfca956b40f99347c9845e3ffab5aa03e1327e5c8727) |
| 54 | pay expired invoice | `InvoiceExpired(0x2e4fe7a0ecd50c0fb6c3066e0038a610e91f2628216a540f4eff913caddc5f9b)` | [`0xf4dd7d29…`](https://explorer-test.qday.info/tx/0xf4dd7d29f8032e95b72c049950d737e0ee410da0ec705cc33b38da30e0f56bae) |
| 55 | cancel expired invoice | `InvoiceExpired(0x2e4fe7a0ecd50c0fb6c3066e0038a610e91f2628216a540f4eff913caddc5f9b)` | [`0x26f8cc18…`](https://explorer-test.qday.info/tx/0x26f8cc180436d54da86999f4210a45441e6ee95d8ae542c343220c93a5e02666) |
| 56 | create zero-amount invoice | `ZeroAmount` | [`0x342cb860…`](https://explorer-test.qday.info/tx/0x342cb8606adb0c533c1a4288495b2e39e89ec40f3e183c29e7e9bbe41cd55799) |
| 57 | create past-due invoice | `InvalidDueDate` | [`0x050ad4d3…`](https://explorer-test.qday.info/tx/0x050ad4d3f01c0f87c975919c7b789a7b68800bfdce6473e124954a31ef894810) |
| 58 | pay with insufficient allowance | `Error(ERC20: transfer amount exceeds allowance)` | [`0x7785c282…`](https://explorer-test.qday.info/tx/0x7785c282ad4eb432306c8eb23af0d95da80b0147e5e1911742124540fab9fd8f) |
| 59 | pay triple amount | `AmountMismatch(0xd92b73f0b139a4e0518ecf24bb2a22d27ba4a2758448b722d6eab2a0b1b34cbd, 7000, 21000)` | [`0xba7070cc…`](https://explorer-test.qday.info/tx/0xba7070cc7babfa845a5eed5147c9aa702ec03ec1fafdd3de5a9962770e586cfd) |
| 60 | pay 1 wei | `AmountMismatch(0xd92b73f0b139a4e0518ecf24bb2a22d27ba4a2758448b722d6eab2a0b1b34cbd, 7000, 1)` | [`0x94e508d3…`](https://explorer-test.qday.info/tx/0x94e508d3900d70f1d64712f07cd42913ac639d53143ad9d9b03cca8a5a85263f) |
| 61 | pay amount+1000 | `AmountMismatch(0xd92b73f0b139a4e0518ecf24bb2a22d27ba4a2758448b722d6eab2a0b1b34cbd, 7000, 8000)` | [`0xae18ef4a…`](https://explorer-test.qday.info/tx/0xae18ef4a6f29070a378d3a9e7dcf3fb4d578dd5912e05a76fbf980a1939598dd) |
| 62 | cancel nonexistent invoice | `InvoiceNotFound` | [`0x86616f9a…`](https://explorer-test.qday.info/tx/0x86616f9a86de7305510fd2d5127969d72246fe596b6333403328a2b5d05f8a0e) |
| 63 | refund nonexistent invoice | `InvoiceNotFound` | [`0x222f9986…`](https://explorer-test.qday.info/tx/0x222f9986e6a46b3307c555bc34845ddf79eddcc1e9b3da82bd0143eb84ed348c) |
| 64 | refund cancelled invoice | `NotPaid(0x9fa00b147a3f4a56c0cd9792cf7ac9254a748e2f43f7fdfbca431021133cc4ac)` | [`0x33bfbd39…`](https://explorer-test.qday.info/tx/0x33bfbd394395cb8e0b543f232bc093861295ae236bb0c54fb9e14e494863605e) |
| 65 | refund paid invoice by payer | `NotCreator(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x3c0444eb…`](https://explorer-test.qday.info/tx/0x3c0444eb3d9beabfd459b1b658b132e235f9cf1878969f7e7de76d064bd00fcc) |

### agent — 25 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 66 | register duplicate agent | `AgentAlreadyRegistered(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xd7efc862…`](https://explorer-test.qday.info/tx/0xd7efc86280a7482bc8c340f937539f4a273fc7ce266d2229caebb093ced8c977) |
| 67 | register duplicate name | `NameTaken` | [`0x5dda4ba9…`](https://explorer-test.qday.info/tx/0x5dda4ba92c86e80ad22fad3c1cd782aea24c5721bb1a55870d277958f727b51d) |
| 68 | register zero limit | `InvalidSpendLimit` | [`0xc8d7e710…`](https://explorer-test.qday.info/tx/0xc8d7e7105a5487fb0f17720a52fda47ed944d5a36cd6053ab27c4fd1c923175c) |
| 69 | register past expiry | `InvalidExpiry` | [`0x9e262928…`](https://explorer-test.qday.info/tx/0x9e2629288a3881cf2af87e32603ae51fd2de6c0f7966fd94030395f0fe5b3d9a) |
| 70 | register zero address | `ZeroAddress` | [`0x2814a5a9…`](https://explorer-test.qday.info/tx/0x2814a5a9e187f14072942ea14a7906ea888eae66f967b1eb5e31e18db0d811dc) |
| 71 | register empty name | `EmptyName` | [`0x11aeb534…`](https://explorer-test.qday.info/tx/0x11aeb5341ad7742a249bc08c7a93ec6c928581c82ba570231a65886be0da7a18) |
| 72 | payAsAgent impersonation | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x91930901…`](https://explorer-test.qday.info/tx/0x91930901551ae4117bf1a80fee7ef878640eeab35599a45a02b5ee211a928c2c) |
| 73 | payAsAgent by owner (not agent key) | `NotAgentOwner(0x31a8dbf0a06F9eCBF69FFc45D4A3108fF095b11B, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x239aed0e…`](https://explorer-test.qday.info/tx/0x239aed0ee505a2f49e2ed9aada1d644e0ccbdf6c781788bd5cb4ed24fc116e1d) |
| 74 | agent over limit 16000 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 16000)` | [`0xb0edb8ad…`](https://explorer-test.qday.info/tx/0xb0edb8ad4c8162a5f54399b4f87ddbead61b727d5e8d4ee65e1d3e140f327648) |
| 75 | agent over limit 20000 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 20000)` | [`0xebb648a8…`](https://explorer-test.qday.info/tx/0xebb648a8328a0e200880049bc627e6f2c589841d9a2f92c27ee1949fea1b6eab) |
| 76 | agent over limit 15001 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 15001)` | [`0xe22c5942…`](https://explorer-test.qday.info/tx/0xe22c5942e92b508e9f5e5d2b9f91979b0d7ac8a2598c1be7a275abdeb9e2e1b0) |
| 77 | allowlist bypass payee 0x3b3e51 | `PayeeNotAllowlisted(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0x3b3e51BE27B6227D9a1864a2aE63Bb1b3E3638c1)` | [`0x47aeb03f…`](https://explorer-test.qday.info/tx/0x47aeb03f0240b667a7e86832856d88f8c282f86e56137df6bca9c02f118f3538) |
| 78 | allowlist bypass payee 0x899d34 | `PayeeNotAllowlisted(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0x899d34FC9d22DdbfcfeE3f83060be5109490AFF7)` | [`0x61e438ab…`](https://explorer-test.qday.info/tx/0x61e438abe632cb97dab31168b9144b6edf3fece267a563b84957e917d0d1e7dc) |
| 79 | allowlist bypass payee 0x4be591 | `PayeeNotAllowlisted(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0x4be591ECCEFE6ab839707cb468d9DbCB4BD0f878)` | [`0x48bb76b3…`](https://explorer-test.qday.info/tx/0x48bb76b3e50af3d77c07dc571d6e0c78214facb5d783734a50213a79afe0ae86) |
| 80 | setAgentPayee by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x3e455ae4…`](https://explorer-test.qday.info/tx/0x3e455ae4bf50f78e401dba9775311f39010bd19d6aea32302978db25315c345b) |
| 81 | setAllowlistOnly by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xa452824c…`](https://explorer-test.qday.info/tx/0xa452824cde6e96d7bc9c24a0733cd3cf89dafb164aef64e0c2c0ee1a598b8054) |
| 82 | agent pays expired invoice | `InvoiceExpired(0x808c689859106646cb95674c127d61f4b65aeffb6568f2a8db6402297e94ec05)` | [`0x57973457…`](https://explorer-test.qday.info/tx/0x57973457c93f78b33083fdfb79bdefca0221c191f69d3c24083646f02f2ff2c1) |
| 83 | agent pays cancelled invoice | `InvoiceNotOpen(0x90beada54db9bc9074e1e30bff1f85a204592d400d5ceb267c0a8b8c535fab7e)` | [`0x8acb5578…`](https://explorer-test.qday.info/tx/0x8acb55785b9f5d8f5ed0773f4a9c3137c46f20aebe4131c331d7dcfa2f406946) |
| 84 | agent pays nonexistent invoice | `InvoiceNotFound` | [`0x039b3f21…`](https://explorer-test.qday.info/tx/0x039b3f21b801201031c36ab2ab75ffbcacab5df20abfc32b5c0ea4f40ab8aa19) |
| 85 | agent over limit (2) 15500 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 15500)` | [`0xfb7e81fc…`](https://explorer-test.qday.info/tx/0xfb7e81fcd9ba69548a7d0919f812db003e045f18b96d986fa7b2b24cc6a95674) |
| 86 | agent over limit (2) 19999 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 19999)` | [`0x23e9f7e8…`](https://explorer-test.qday.info/tx/0x23e9f7e836fb51ae0300fdfb2eea6639acb6767e09a53be078d77b3129d1b63c) |
| 87 | agent over limit (2) 100000 | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 5000, 20000, 100000)` | [`0xd4954136…`](https://explorer-test.qday.info/tx/0xd49541360ac653d6099d22fca655f8877e72187ff8ddb24c3de4680f5e8aa86f) |
| 92 | revoked agent pays | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x70b5e08c…`](https://explorer-test.qday.info/tx/0x70b5e08ce7f51a515ec40d0416d75e41cbb6798c3687b2e5bd7d9e8019b004dc) |
| 94 | revoke already-revoked agent | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xb8ab8498…`](https://explorer-test.qday.info/tx/0xb8ab8498d02729f5ca2159d6b925bd0d3166eb514524a5d55eb6e9def984ee20) |
| 95 | revoke by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xd2236a5b…`](https://explorer-test.qday.info/tx/0xd2236a5bfb714ae7c77c0ff55eb605459b9b8a1459d3b98627bac148d52ed020) |

### subs — 25 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 180 | createPlan zero amount | `ZeroAmount` | [`0xa93e997f…`](https://explorer-test.qday.info/tx/0xa93e997f1d256d96e29b97387f6fed59e786715b306689c725528c22c14620bf) |
| 181 | createPlan interval 59 | `InvalidInterval` | [`0x339f909e…`](https://explorer-test.qday.info/tx/0x339f909ecb8f9461172102509a17d24fcd38baf5bd08a8abbb92450df0c67f86) |
| 182 | createPlan interval 0 | `InvalidInterval` | [`0xc13a34f6…`](https://explorer-test.qday.info/tx/0xc13a34f67031879738398a2755c5053f8e0f2c00e20b143074842a8290b5b65d) |
| 183 | subscribe nonexistent plan | `PlanNotFound(999999)` | [`0xdb3cb42d…`](https://explorer-test.qday.info/tx/0xdb3cb42da4b667ac1edcdf30deee73dfcfdc39ca285f73689b67e91663db6ad2) |
| 184 | subscribe without allowance | `InsufficientAllowance(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 3000)` | [`0x85097385…`](https://explorer-test.qday.info/tx/0x850973857e9c930d50cc9a92da46d3dbaf27afbc2ea69fd838cfe5d6afd1cce2) |
| 185 | deactivate plan by stranger | `NotPlanMerchant(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 5)` | [`0x4ebd1a92…`](https://explorer-test.qday.info/tx/0x4ebd1a921686e9e4d4faa0a87735b4adc42afaaa21a35b47ac935c88aa9f5aa0) |
| 186 | deactivate nonexistent plan | `PlanNotFound(999999)` | [`0x5d27d748…`](https://explorer-test.qday.info/tx/0x5d27d748c7da5bf11cdea02e940c84c1419fc914142e33d64ff29fa27fa94514) |
| 187 | double collect same period | `SubscriptionNotDue(6, 1796882979)` | [`0x5495dff9…`](https://explorer-test.qday.info/tx/0x5495dff9a1e38991d0f6a4cc8279115ee127ef3241d79694054bb9df7913499e) |
| 188 | collect nonexistent sub | `SubscriptionNotFound(999999)` | [`0x94188f92…`](https://explorer-test.qday.info/tx/0x94188f929af691516232cec86ea68c49189cefe2e5ccf2fe1a836e6cbce74c9a) |
| 189 | cancel by stranger | `NotSubscriber(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 6)` | [`0x7f23e956…`](https://explorer-test.qday.info/tx/0x7f23e956acf176deb82568f2e925c28bcc327dfe1c35542b3b9515eca7f463dc) |
| 190 | cancel nonexistent sub | `SubscriptionNotFound(999999)` | [`0x9257c03a…`](https://explorer-test.qday.info/tx/0x9257c03a2ef2f194c8f69c69ce1e21b44de8f2ca7d27283c75949e92d5950894) |
| 191 | collect after complete | `SubscriptionInactive(6)` | [`0x4d19dab9…`](https://explorer-test.qday.info/tx/0x4d19dab9ab3f70d585852cf6d6564e2bb2857d0bbf74edadd999aa40ad7087c4) |
| 192 | cancel completed sub | `SubscriptionInactive(6)` | [`0x85aab1c0…`](https://explorer-test.qday.info/tx/0x85aab1c077780c692ae19733070a2492a4be4c2011ab7baf2a679996d63b54a8) |
| 193 | collect cancelled sub | `SubscriptionInactive(7)` | [`0x4b509644…`](https://explorer-test.qday.info/tx/0x4b5096445bcde2d27c1acc4fe915d1597cf4d8359a5fecb1a84dfd65e74a630e) |
| 194 | cancel twice | `SubscriptionInactive(7)` | [`0x92b9dfdd…`](https://explorer-test.qday.info/tx/0x92b9dfddc50a98fdfd749ccde83256527dcca0c8b91bb66914cd7fb4f109b962) |
| 195 | collect deactivated plan | `PlanInactive(5)` | [`0xa3674bbc…`](https://explorer-test.qday.info/tx/0xa3674bbc70850b8ca5da33e92ae9133915cc47d9dad7e32f2ca48e06dd9bbe0a) |
| 196 | subscribe deactivated plan | `PlanInactive(5)` | [`0x102c5335…`](https://explorer-test.qday.info/tx/0x102c5335b2f55cce431e2e908e798d9dbc2bc46b69191cdc3e74cb57e0c0f342) |
| 197 | collect after allowance exhausted | `InsufficientAllowance(0x4be591ECCEFE6ab839707cb468d9DbCB4BD0f878, 2000)` | [`0xb7c65e49…`](https://explorer-test.qday.info/tx/0xb7c65e4976baa3ef6cf62e904dceea906013f72b38ddb263e915eb4975cc58bd) |
| 198 | subscribeAsAgent impersonation | `NotSubscriber(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 7)` | [`0x3b99b4cd…`](https://explorer-test.qday.info/tx/0x3b99b4cddf19c729c784855dee4574b5f2d1ab63ef38c5163db7a03d13fc5778) |
| 199 | agent collect above auto limit | `ApprovalRequired(0x25161d24269ec093cd210aff48e4a3b714fb83153bb7948b33fe88a6e005b953, 3000, 2000)` | [`0xc901a7ae…`](https://explorer-test.qday.info/tx/0xc901a7aee90ef6e6683f3b524489c917e2e4e6e9f640790e99da94273e137d04) |
| 200 | agent collect after revoke | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xffec945a…`](https://explorer-test.qday.info/tx/0xffec945a5c006ce16a4a1d76a61c5151e311a625d35f33e88f81c62aefca1809) |
| 201 | subscribeAsAgent revoked | `NotSubscriber(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 7)` | [`0x910fb02a…`](https://explorer-test.qday.info/tx/0x910fb02a6304ec5110391fa88f19673d9fd9f5bf92cc9af40dfe22aa9c3d2b97) |
| 202 | collect above-limit agent sub | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 0, 50000, 60000)` | [`0x8349a5e9…`](https://explorer-test.qday.info/tx/0x8349a5e91ffccae1e4fc6b349d3acc77bb586659a946dec17384d405bff04d20) |
| 203 | collect with insufficient balance | `Error(ERC20: transfer amount exceeds balance)` | [`0x1fb6eeb4…`](https://explorer-test.qday.info/tx/0x1fb6eeb4b188881d8b54d64af91df159693db050aec0b676b8b8f420c50a4cab) |
| 204 | subscribeAsAgent nonexistent plan | `PlanNotFound(999999)` | [`0x42505c89…`](https://explorer-test.qday.info/tx/0x42505c89bd90cc4cfa63ec1bcdb8d343fdb41abcaefa81ff0cd22e2ae5ebad94) |

### netting — 22 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 158 | settle 1-invoice set | `NetSetTooSmall` | [`0x4ebfaa71…`](https://explorer-test.qday.info/tx/0x4ebfaa71ed13d4fe7a61e286024b7014ef69d3ebde46510860b3ab2a627d6b38) |
| 159 | settle duplicate invoice | `DuplicateInvoice(0x4bc141e5cd36b65b458d6eced76bb9987f76e26037c00e12dbc4f59f724f9ebe)` | [`0xb7bce833…`](https://explorer-test.qday.info/tx/0xb7bce8338863df58c2e2a914e5305102a9f3dfd704c41d6273dc0053131115a6) |
| 160 | settle length mismatch | `LengthMismatch` | [`0xa56f9411…`](https://explorer-test.qday.info/tx/0xa56f9411fe87d0fa8d3c020213a12658f3741acc385f5ec36d2417886023d604) |
| 161 | settle zero payer | `ZeroAddress` | [`0x49ce8f75…`](https://explorer-test.qday.info/tx/0x49ce8f7585a378a07d46a6a9d36ace9ce07c4ba9670f96e31eccdda36777cafc) |
| 162 | replay settled set | `AlreadyPaid(0x4bc141e5cd36b65b458d6eced76bb9987f76e26037c00e12dbc4f59f724f9ebe)` | [`0x43551622…`](https://explorer-test.qday.info/tx/0x435516222c6fc71678be12ae63c23f9dbbb36fa3c95094307b677b4946045fa1) |
| 163 | forged consent (stranger signs) | `InvalidConsent(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x1a118757…`](https://explorer-test.qday.info/tx/0x1a1187574c79a786b7c0417d53dafcb030aea4e7d9afee6a42353c72e16de5a3) |
| 164 | consent wrong setHash | `InvalidConsent(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x9715745f…`](https://explorer-test.qday.info/tx/0x9715745f2dfe48f1fa59492d82ed1c55f15b81779556d7c137fa89d440e59a36) |
| 165 | expired consent | `ConsentExpired(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x9b244af0…`](https://explorer-test.qday.info/tx/0x9b244af0a3c55204eec4525aac5291323f3f27943c330329c756bbdec6b7a4ab) |
| 166 | maxDebit below debit | `ConsentDebitExceeded(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005, 2000, 1999)` | [`0x8fc16961…`](https://explorer-test.qday.info/tx/0x8fc16961a77a3758a2b904a66868cb4e70282602e0270af1dabb127def6d5f47) |
| 167 | malleable consent signature | `InvalidConsent(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x403e36db…`](https://explorer-test.qday.info/tx/0x403e36dbde62baafd1bcd2737eceb3b796e50c81864c9f5ba57baa7f0b196b46) |
| 168 | consent count mismatch (missing) | `LengthMismatch` | [`0x1ea604e5…`](https://explorer-test.qday.info/tx/0x1ea604e56dbc5cc3de138d2943a7b5b5575cc65fa838514868ae5b447b2aea04) |
| 169 | consent count mismatch (extra) | `LengthMismatch` | [`0xd90ebbda…`](https://explorer-test.qday.info/tx/0xd90ebbda0e9bc9992e36b3939403ca7aeadb1f68be6de8ee23d4b9ec92886239) |
| 170 | garbage consent signature | `InvalidConsent(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0xd7fbf607…`](https://explorer-test.qday.info/tx/0xd7fbf607d2b0e73b26bdad4a98ffb09e2143f9dcee82b49a021cc6de8d97c85d) |
| 171 | settle with zero allowance (atomic) | `Error(ERC20: transfer amount exceeds allowance)` | [`0x560ce2bb…`](https://explorer-test.qday.info/tx/0x560ce2bb90ed53377dba5d669441f2c128aa1de9c954f445e853944d4defa01d) |
| 172 | settle with cancelled member | `InvoiceNotOpen(0xf43bfd25625777f391a94cf369dc070d64714a7b8bda926f1b52d34c660fde9f)` | [`0xda439fe6…`](https://explorer-test.qday.info/tx/0xda439fe6c69f714e520164aeec7ba64baf1f80ea13911db96b9bbc538fa45054) |
| 173 | agent netting gross-limit evasion (cycle) | `SpendLimitExceeded(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609, 3000, 50000, 60000)` | [`0xeedf0bdb…`](https://explorer-test.qday.info/tx/0xeedf0bdbd0dad97c2783e9d7c6a6d1db7028ac223bb9b2bbfab032c689e0e51a) |
| 174 | settleNetAsAgent impersonation | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x51f183df…`](https://explorer-test.qday.info/tx/0x51f183df64ad62de3e0502eae191ac415438df1c22a080eae1ceb5a76e8e6354) |
| 175 | settle 129-invoice set | `NetSetTooLarge` | [`0x0d64ccf2…`](https://explorer-test.qday.info/tx/0x0d64ccf20c6a4c9df822e7f1377c1b52ffb04016a791a0e02409826f530986ad) |
| 176 | settle with paid member | `AlreadyPaid(0x740638539536567bbfe54806d5dfd9731de195e6810c808a8ce2f3dd5670cbdc)` | [`0x83474605…`](https://explorer-test.qday.info/tx/0x83474605f4ca9d0cbce164bf1cdc85ed8e52e7cded8ad2496deb464e5b769c72) |
| 177 | consent signed by creditor not debtor | `InvalidConsent(0x55C977555124C72bBaD1576d92c1Fc6afe5d0005)` | [`0x80a51ec6…`](https://explorer-test.qday.info/tx/0x80a51ec6202af4c39505da70f794b0d721150611b7e4d759330cc7e42368ca23) |
| 178 | settleNetAsAgent by owner not agent key | `NotAgentOwner(0x31a8dbf0a06F9eCBF69FFc45D4A3108fF095b11B, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xcaef6396…`](https://explorer-test.qday.info/tx/0xcaef639655a6e914ca85aeaae743d90d079bbc6051a8acf3cf1ef5d1a215b70a) |
| 179 | settle with expired member | `InvoiceExpired(0x15b8404de1e36169639bc5ad125e0d36176628ca38c525e773f3f2c14c62f6ac)` | [`0xc9d46058…`](https://explorer-test.qday.info/tx/0xc9d46058c2b848faf4e939d3fb3c8c5b36695621e66b5165afc4f62b46ed44b0) |

### batch — 11 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 147 | payBatch empty | `EmptyBatch` | [`0x4465cb0a…`](https://explorer-test.qday.info/tx/0x4465cb0af5a9eae930ed752e17eb4bf3caea368e767c941e1f192999bc1fc02a) |
| 148 | payBatch duplicate | `DuplicateInvoice(0xbd84418e5d26379cf6717c078eedfcf6fba5d99c33e69ae3b3d5877d7fc46235)` | [`0x8c8eed2b…`](https://explorer-test.qday.info/tx/0x8c8eed2be8902a16d1ecdda24a4776ea79df3bb8a1d39d52355486917fcf48b0) |
| 149 | payBatch with paid invoice | `AlreadyPaid(0xbd84418e5d26379cf6717c078eedfcf6fba5d99c33e69ae3b3d5877d7fc46235)` | [`0x0405eae6…`](https://explorer-test.qday.info/tx/0x0405eae6c2806501cf47e8cb5efc80c0017e0d09bbea8c8f881aa50764a9fc0f) |
| 150 | payBatchAsAgent impersonation | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xc8df4f76…`](https://explorer-test.qday.info/tx/0xc8df4f76ed8868345802af418361fcda631c447dd30c2f58d8fca68249c240c9) |
| 151 | createInvoicesBatch 129 | `BatchTooLarge` | [`0xf46b884e…`](https://explorer-test.qday.info/tx/0xf46b884e2fb03f8e04ef35daa33e38535a6779ffa402284aa9b6a15bb1f2fb1c) |
| 152 | createInvoicesBatch zero amount | `ZeroAmount` | [`0x9aa7dec8…`](https://explorer-test.qday.info/tx/0x9aa7dec8e9a93a44c220194e9ec95d3f04441485e401a9f4a5032ca9c5d6d4a9) |
| 153 | createInvoicesBatch length mismatch | `LengthMismatch` | [`0x40390d01…`](https://explorer-test.qday.info/tx/0x40390d018048f7d9f91380fa2cb65ab0736cf562d261a5d1666a480e983a4e96) |
| 154 | createInvoicesBatch empty | `EmptyBatch` | [`0xbb29ad57…`](https://explorer-test.qday.info/tx/0xbb29ad577eed5b429d760cb23d3d94ffbc903cc33abc31a81b21979949824303) |
| 155 | createInvoicesBatch past due | `InvalidDueDate` | [`0x7a25405e…`](https://explorer-test.qday.info/tx/0x7a25405e9ff2f99bf5cb5cd0dbd569a2e8d6355192a710615e66cb88540c6b3b) |
| 156 | payBatch with nonexistent member | `InvoiceNotFound` | [`0x9b52d900…`](https://explorer-test.qday.info/tx/0x9b52d9004f57d11f8782d9c3163035033a1bda8b75d90d2c2b7784d7436d02df) |
| 157 | payBatchAsAgent gross over limit | `ApprovalRequired(0x5c994bb2d1b65f8459986f03dcf2311f09f4a2bcaeb397d986e44588ed19f23d, 30000, 2000)` | [`0xe693851f…`](https://explorer-test.qday.info/tx/0xe693851f7d533f545514aac16115864ca043a18a5e5856e982acd533890049dc) |

### delegation — 6 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 96 | sub limit exceeds parent remaining | `SubLimitExceedsParent` | [`0xd5c65a16…`](https://explorer-test.qday.info/tx/0xd5c65a163d04816252984128f324d3d07d75684e5b055d063b1d5183a0c377d6) |
| 97 | sub expiry exceeds parent | `SubExpiryExceedsParent` | [`0x438b47cf…`](https://explorer-test.qday.info/tx/0x438b47cf18a46747fefd1a58f9da7bcad01cdd428ed6d87ed62577b06352f9fb) |
| 98 | sub registration by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x43aa9ad9…`](https://explorer-test.qday.info/tx/0x43aa9ad980abf7f8ff226c879cf93e3c02b287681e053b2fe6321fec804b890e) |
| 99 | sub over own limit | `SpendLimitExceeded(0x2121C7273391213998EcDEE9C32cdE29AFAEFD6e, 3000, 8000, 6000)` | [`0xccccd31d…`](https://explorer-test.qday.info/tx/0xccccd31dfae87be3ff119c537a09c99b84f51c406193b107e5372f9c1439e873) |
| 104 | sub pays after parent killed | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x3931f95d…`](https://explorer-test.qday.info/tx/0x3931f95ddf187a2c78b2d8f5b73645b66d5005f8c519d8399391fa9cc5733bb8) |
| 105 | depth cap exceeded (depth 5) | `MaxDepthExceeded` | [`0x43ad6a75…`](https://explorer-test.qday.info/tx/0x43ad6a756cdaaace8b4c80f45d344a39885dcdb53bac1b98bf6fdf1d98ce889d) |

### gasless — 5 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 88 | garbage signature | `Error(ECRecover: invalid signature)` | [`0xfe2a048e…`](https://explorer-test.qday.info/tx/0xfe2a048e4205ca62d8e8cf03dc700cffdadfe1c934e7b6c3d093dc4bdc50bbf8) |
| 89 | signature bound to wrong nonce | `Error(FiatTokenV2: invalid signature)` | [`0x27984a82…`](https://explorer-test.qday.info/tx/0x27984a82ebbf7a1e105dc9f1c9bd7e518363edbc4ec68adc4b8022f032d55fc6) |
| 90 | expired authorization | `Error(FiatTokenV2: authorization is expired)` | [`0x05c25789…`](https://explorer-test.qday.info/tx/0x05c25789a08d49d60410d9f63ea774fb706c6e0f4a984f8a7df126f73b4dc1f1) |
| 91 | replay gasless authorization | `AlreadyPaid(0xacdd217b27737bb82b3600a60b042729301ce4d68f71fe5cfa8de6ff94000be9)` | [`0x61eb5bad…`](https://explorer-test.qday.info/tx/0x61eb5baddb6af30ee6f6b404e31868dff114ea2f62c6f02b62b6e16f0dd4a772) |
| 93 | pre-signed agent gasless after revoke | `AgentIsRevoked(0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x711c9a05…`](https://explorer-test.qday.info/tx/0x711c9a058ec6f2737a798e8be8bf1c821b6e60f954e9ed18d32a8c46a195597a) |

### wiring — 5 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 211 | setSubscriptionsContract again | `NotDeployer(0x31a8dbf0a06F9eCBF69FFc45D4A3108fF095b11B)` | [`0x45c7500c…`](https://explorer-test.qday.info/tx/0x45c7500ce4dc41d104282e7206a7ee8de4b5c5ee110a48fe851b1ab824a87795) |
| 212 | createInvoiceFor by stranger | `NotSubscriptionsContract(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0x189046dc…`](https://explorer-test.qday.info/tx/0x189046dc8e6e4ed1fede6fbbcbe39df273493a005b65a3182778f678a17711fd) |
| 213 | collectInvoicePayment by stranger | `NotSubscriptionsContract(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0xff0dbab3…`](https://explorer-test.qday.info/tx/0xff0dbab39b1591199014561d972fd43bdd9390dcf787c6052bd4fcea595031eb) |
| 214 | collectInvoicePaymentAsAgent by stranger | `NotSubscriptionsContract(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0xd2125d95…`](https://explorer-test.qday.info/tx/0xd2125d95e7375816359f51af0103b2b9921de5b49403c2716cefd4ae03ce59dd) |
| 215 | collectInvoicePayment by merchant | `NotSubscriptionsContract(0xBdEb585CD2c176288681BaedB3e8f6c32AaBAc61)` | [`0xf9b1b859…`](https://explorer-test.qday.info/tx/0xf9b1b859b8584da7acc912f5c6ab19bf0f4f60a886c4af8d51c8918d8bd2071f) |

### guardian — 4 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 100 | guardian tries to pay as agent | `NotAgentOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x3ecf026b…`](https://explorer-test.qday.info/tx/0x3ecf026be863d87e1606c683367fb13c673d7ba30e60e7f27d6ed458dcd989b7) |
| 101 | guardian tries to set allowlist | `NotAgentOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x18c309d8…`](https://explorer-test.qday.info/tx/0x18c309d8f1807fcd6d81253b35aa14c5971c772321213723cf631490f1504d2b) |
| 102 | guardian tries to set auto limit | `NotAgentOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0xc1a252e4…`](https://explorer-test.qday.info/tx/0xc1a252e435f1409eb0abf0460cad5eef7c0816905d60ae7c9e7ab9d41aafe078) |
| 103 | guardian tries to set guardian | `NotAgentOwner(0x9BAf6c705012fB9EE132C8473d13be45380B4A48, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x3cb02f4f…`](https://explorer-test.qday.info/tx/0x3cb02f4f3d6d816cf73dddb88ef2c5148fbe7f63d3adde51811233c64fe58dbf) |

### attest — 4 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 205 | double anchor | `AttestationAlreadyAnchored(0xac9af96a37039c5a29aa00866c0a79bfac4611ec009d5c8d92b8f02ca367e81c)` | [`0x0129ba8f…`](https://explorer-test.qday.info/tx/0x0129ba8f6ef54afd47c8e7f1d8493062d7561a21b23b0378dcfb503fa72cd8d3) |
| 206 | anchor by stranger | `NotCreator(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0xfb718ad0…`](https://explorer-test.qday.info/tx/0xfb718ad0ef8671a40f3637e90519ad5adfe61ccc1ea0338fb5e14fe0aed4679b) |
| 207 | anchor zero hash | `ZeroHash` | [`0x28bf4314…`](https://explorer-test.qday.info/tx/0x28bf431469ee857328a0564dfb9c5bf182fd5991483c697e68be6156b7a87829) |
| 208 | anchor nonexistent invoice | `InvoiceNotFound` | [`0x2d16cd2f…`](https://explorer-test.qday.info/tx/0x2d16cd2fefa0182df7fcbb80c587ec447a10ab309ca06298032a951b1068740d) |

### identity — 2 refused

| # | Attack | Revert error | Tx |
|---|---|---|---|
| 209 | set identity by stranger | `NotAgentOwner(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267, 0x10021d71D7Ea9b7a151763d5d76aA9F0e9904609)` | [`0x3e5c3482…`](https://explorer-test.qday.info/tx/0x3e5c34822d1bd56874d55224c916f6fc632089b2898a48e683fe43ff38a5d682) |
| 210 | set identity for ghost agent | `AgentNotFound(0x1ba9cd25E1Dd1574B1282469dB4b5870480c1267)` | [`0xd121f398…`](https://explorer-test.qday.info/tx/0xd121f398bb6b3ffb386bd6fcf7cc45b51c69bcaa4dcc6af107db6c9c2a950e33) |

Combined with §F (17/17) and §G (16/16), live mined attacks refused by
this build family now total **248** (215 against V4
in this campaign + 33 against V1/V2), alongside 324
genuine controls in the V4 run that all succeeded.
