#!/usr/bin/env node
// Fails if any contract compiled from contracts/src uses an opcode Aevum (Shanghai EVM) doesn't have.
// Usage: node tools/check-shanghai.mjs [contracts/out]
//
// Two independent checks per artifact:
//  1. The solc metadata must record evmVersion "shanghai" — solc cannot emit
//     Cancun opcodes (MCOPY/TLOAD/TSTORE/BLOBHASH/BLOBBASEFEE) for that target.
//  2. A reachability walk over the bytecode (following fallthrough and
//     PUSH-target jumps from offset 0) must not reach a Cancun-only opcode.
//     A naive linear walk is NOT used: viaIR output embeds data segments
//     (hash constants, jump data) whose bytes can alias Cancun opcodes when
//     walked linearly, producing false positives (observed on AevumPayV4:
//     0x49 inside a PUSH32 typehash, 0x5e inside the CBOR tail).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CANCUN_ONLY = { 0x49: "BLOBHASH", 0x4a: "BLOBBASEFEE", 0x5c: "TLOAD", 0x5d: "TSTORE", 0x5e: "MCOPY" };
const TERMINAL = new Set([0x00, 0x56, 0xf3, 0xfd, 0xfe, 0xff]); // STOP JUMP RETURN REVERT INVALID SELFDESTRUCT
const outDir = process.argv[2] ?? "contracts/out";

function* artifacts(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* artifacts(p);
    else if (name.endsWith(".json")) yield p;
  }
}

// Parse instructions linearly (offset -> {op, pushValue, next}) — used only as
// the instruction map for the reachability walk, never as the verdict itself.
function parse(code) {
  const insns = new Map();
  for (let i = 0; i < code.length; ) {
    const op = code[i];
    let pushValue = null;
    let size = 1;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      pushValue = 0n;
      for (let k = 0; k < n && i + 1 + k < code.length; k++) pushValue = (pushValue << 8n) | BigInt(code[i + 1 + k]);
      size = 1 + n;
    } else if (op === 0x5f) {
      pushValue = 0n; // PUSH0
    }
    insns.set(i, { op, pushValue, next: i + size });
    i += size;
  }
  return insns;
}

function findReachableBad(hex) {
  const code = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (code.length === 0) return [];
  const insns = parse(code);
  const bad = [];
  const seen = new Set();
  const work = [0];
  while (work.length) {
    let pc = work.pop();
    let lastPush = null;
    while (pc !== undefined && insns.has(pc) && !seen.has(pc)) {
      seen.add(pc);
      const { op, pushValue, next } = insns.get(pc);
      if (CANCUN_ONLY[op]) bad.push(`${CANCUN_ONLY[op]} at byte ${pc}`);
      if (op === 0x56 || op === 0x57) {
        // JUMP / JUMPI: target is the most recent PUSH value when statically known.
        if (lastPush !== null && insns.has(Number(lastPush))) work.push(Number(lastPush));
        if (op === 0x56) break;
      }
      if (pushValue !== null) lastPush = pushValue;
      if (TERMINAL.has(op)) break;
      pc = next;
    }
  }
  return bad;
}

let checked = 0;
let failed = 0;
for (const file of artifacts(outDir)) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const meta = typeof a.metadata === "string" ? JSON.parse(a.metadata) : a.metadata;
  const source = Object.keys(meta?.settings?.compilationTarget ?? {})[0] ?? "";
  if (!source.startsWith("src/")) continue; // only our contracts, not forge-std/test helpers
  if (meta?.settings?.evmVersion !== "shanghai") {
    failed++;
    console.error(`✗ ${source}: evmVersion is "${meta?.settings?.evmVersion}", not "shanghai"`);
    continue;
  }
  for (const [kind, hex] of [["runtime", a.deployedBytecode?.object], ["creation", a.bytecode?.object]]) {
    if (!hex || hex === "0x") continue;
    checked++;
    const bad = findReachableBad(hex);
    if (bad.length) {
      failed++;
      console.error(`✗ ${source} (${kind}): reachable ${bad.join(", ")}`);
    }
  }
}
if (checked === 0) {
  console.error(`No artifacts from src/ found in ${outDir}. Run \`forge build\` first.`);
  process.exit(1);
}
if (failed) {
  console.error("\nThese opcodes don't exist on Aevum. Set evm_version = \"shanghai\" in foundry.toml.");
  process.exit(1);
}
console.log(`✓ ${checked} bytecode blobs checked: Shanghai-safe (evmVersion=shanghai + no reachable Cancun opcodes).`);
