#!/usr/bin/env node
/**
 * Post-quantum invoice attestation for AevumPayV2 (NIST FIPS 204 ML-DSA-65).
 *
 * A merchant signs the canonical invoice terms with an ML-DSA-65 key and
 * anchors keccak256(signature) on-chain via anchorAttestation(invoiceId, hash).
 * Anyone can re-verify the signature off-chain against the anchored hash.
 * The anchor is evidence, not a payment gate (see docs/NETTING.md).
 *
 * Usage:
 *   node pq-attest.mjs sign   --contract 0x… --invoice 0x… --creator 0x… \
 *                             --amount 500000 --memo "Web design" --due 0
 *   node pq-attest.mjs verify --terms '<canonical terms>' --pubkey 0x… --sig 0x…
 *
 * `sign` generates an ephemeral keypair unless --seed <64-hex-chars> is given
 * (32-byte seed). It prints JSON: { terms, publicKey, signature, attestationHash }.
 * Anchor it with: cast send <v2> "anchorAttestation(bytes32,bytes32)" <invoice> <hash>
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { keccak256, toHex } from "viem";

const args = Object.fromEntries(
  process.argv.slice(3).reduce((acc, a, i, arr) => {
    if (a.startsWith("--")) acc.push([a.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const cmd = process.argv[2];

function canonicalTerms({ contract, invoice, creator, amount, memo, due }) {
  return [
    "AevumPay invoice attestation",
    "chainId:44005",
    `contract:${contract.toLowerCase()}`,
    `invoiceId:${invoice.toLowerCase()}`,
    `creator:${creator.toLowerCase()}`,
    `amount:${amount}`,
    `memo:${memo}`,
    `dueAt:${due}`,
  ].join("\n");
}

if (cmd === "sign") {
  for (const k of ["contract", "invoice", "creator", "amount", "memo", "due"]) {
    if (args[k] === undefined) throw new Error(`missing --${k}`);
  }
  const terms = canonicalTerms(args);
  const seed = args.seed ? Buffer.from(args.seed.replace(/^0x/, ""), "hex") : undefined;
  if (seed && seed.length !== 32) throw new Error("--seed must be 32 bytes (64 hex chars)");
  const { publicKey, secretKey } = seed ? ml_dsa65.keygen(seed) : ml_dsa65.keygen();
  const signature = ml_dsa65.sign(secretKey, new TextEncoder().encode(terms));
  const attestationHash = keccak256(toHex(signature));
  console.log(JSON.stringify({
    terms,
    publicKey: toHex(publicKey),
    signature: toHex(signature),
    attestationHash,
    note: "Anchor attestationHash via AevumPayV2.anchorAttestation(invoiceId, attestationHash). Keep the secret key offline; verify with the verify command.",
  }, null, 2));
} else if (cmd === "verify") {
  for (const k of ["terms", "pubkey", "sig"]) {
    if (args[k] === undefined) throw new Error(`missing --${k}`);
  }
  const ok = ml_dsa65.verify(
    Buffer.from(args.pubkey.replace(/^0x/, ""), "hex"),
    new TextEncoder().encode(args.terms),
    Buffer.from(args.sig.replace(/^0x/, ""), "hex"),
  );
  const attestationHash = keccak256(args.sig);
  console.log(JSON.stringify({ valid: ok, attestationHash }, null, 2));
  if (!ok) process.exit(1);
} else {
  console.error("usage: node pq-attest.mjs sign|verify … (see header)");
  process.exit(1);
}
