#!/usr/bin/env node
/**
 * Regenerate src/abi.ts (the AevumPayV2 ABI portion) from the Foundry artifact.
 *
 * Usage (from aevum-pay/):
 *   forge build --root contracts        # or: cd contracts && forge build
 *   node packages/sdk/scripts/gen-abi.mjs
 *
 * The ERC-20 / EIP-3009 ABIs at the bottom of src/abi.ts are hand-written and
 * preserved across regenerations (everything after the marker line).
 *
 * V3 drop-in: point ARTIFACT at the V3 artifact, rename the export to
 * aevumPayV3Abi, bump AEVUM_PAY_ABI_VERSION, and re-point the `aevumPayAbi`
 * alias. The client reads the ABI only through this module.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../../..");
const ARTIFACT = resolve(ROOT, "contracts/out/AevumPayV2.sol/AevumPayV2.json");
const ARTIFACT_V3 = resolve(ROOT, "contracts/out/AevumPayV3.sol/AevumPayV3.json");
const ARTIFACT_V4 = resolve(ROOT, "contracts/out/AevumPayV4.sol/AevumPayV4.json");
const ARTIFACT_SUBS = resolve(ROOT, "contracts/out/AevumSubscriptions.sol/AevumSubscriptions.json");
const OUT = resolve(here, "../src/abi.ts");
const MARKER = "// ---- hand-written ABIs below (preserved by gen-abi) ----";

if (!existsSync(ARTIFACT)) {
  console.error(`artifact not found: ${ARTIFACT}\nrun \`forge build\` in contracts/ first`);
  process.exit(1);
}

const abi = JSON.parse(readFileSync(ARTIFACT, "utf8")).abi;
const abiV3 = existsSync(ARTIFACT_V3) ? JSON.parse(readFileSync(ARTIFACT_V3, "utf8")).abi : null;
const abiV4 = existsSync(ARTIFACT_V4) ? JSON.parse(readFileSync(ARTIFACT_V4, "utf8")).abi : null;
const abiSubs = existsSync(ARTIFACT_SUBS) ? JSON.parse(readFileSync(ARTIFACT_SUBS, "utf8")).abi : null;

const header = `// Generated from contracts/out/AevumPayV2.sol/AevumPayV2.json — do not edit the
// AevumPayV2 portion by hand. Regenerate: \`forge build\` in contracts/, then
// \`node packages/sdk/scripts/gen-abi.mjs\` from aevum-pay/.
//
// All contract ABIs live in this one module so a future contract version drops
// in by regenerating here and re-pointing the \`aevumPayAbi\` alias (see
// scripts/gen-abi.mjs).
import { parseAbi, type Abi } from "viem";

/** ABI version of the AevumPay contract this SDK targets by default. */
export const AEVUM_PAY_ABI_VERSION = 2 as const;

/** Full ABI of contracts/src/AevumPayV2.sol (Solidity 0.8.24, Shanghai). */
export const aevumPayV2Abi = ${JSON.stringify(abi, null, 2)} as const satisfies Abi;

/** Full ABI of contracts/src/AevumPayV3.sol (Solidity 0.8.24, Shanghai). */
export const aevumPayV3Abi = ${JSON.stringify(abiV3, null, 2)} as const satisfies Abi;

/** Full ABI of contracts/src/AevumPayV4.sol (Solidity 0.8.24, Shanghai). */
export const aevumPayV4Abi = ${JSON.stringify(abiV4, null, 2)} as const satisfies Abi;

/** Full ABI of contracts/src/AevumSubscriptions.sol (Solidity 0.8.24, Shanghai). */
export const aevumSubscriptionsAbi = ${JSON.stringify(abiSubs, null, 2)} as const satisfies Abi;

/** The AevumPay ABI the client uses by default (V2). */
export const aevumPayAbi = aevumPayV2Abi;

`;

let tail = "";
if (existsSync(OUT)) {
  const prev = readFileSync(OUT, "utf8");
  const idx = prev.indexOf(MARKER);
  if (idx >= 0) tail = prev.slice(idx);
}
if (!tail) {
  tail = `${MARKER}

/** Minimal ERC-20 ABI for tUSD8 (6 decimals). */
export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]);

/** EIP-3009 surface of tUSD8 used by AevumPay's gasless payment paths. */
export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);
`;
}

writeFileSync(OUT, header + tail);
console.log(`wrote ${abi.length} ABI entries to ${OUT}`);
