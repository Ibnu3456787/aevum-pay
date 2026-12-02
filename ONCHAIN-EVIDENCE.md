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
passing, 0 failing** — 45 unit + 64 adversarial (56 attack tests + 6
fuzzers, verified at 10,000 runs each) + 1 invariant campaign (4 invariants,
128,000 handler calls) + 6 fork tests vs real tUSD8. The deployed contract
is unchanged; only tests and documentation were added.
