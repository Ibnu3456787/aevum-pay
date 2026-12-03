#!/usr/bin/env node
/**
 * AevumPayV2 live testnet evidence run (QDay Aevum 44005, real tUSD8).
 *
 *   AEVUMPAY_V2=0x… node v2-testnet-evidence.mjs
 *
 * Phases: merchant names -> zero-move cycle netting -> asymmetric netting ->
 * agent netting (mixed consents) -> payBatch vs singles gas -> agent batch ->
 * payee allowlist -> ML-DSA attestation anchor -> 10-epoch agent swarm ->
 * 15 live attack transactions (broadcast, expected to revert on-chain).
 * Writes ../tools/v2-testnet-results.json and prints a markdown summary for
 * ONCHAIN-EVIDENCE.md §G. Testnet only; keys are throwaways from
 * ~/workspace/qday-aevum/keys/ (never printed).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  createPublicClient, createWalletClient, http, parseAbi, parseEventLogs,
  encodeFunctionData, keccak256, toHex, formatUnits,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const V2 = process.env.AEVUMPAY_V2;
if (!V2) throw new Error("set AEVUMPAY_V2 to the deployed AevumPayV2 address");
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });

const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
// Actor keys persist across reruns (testnet throwaways, mode 600, outside the repo)
// so funding is top-up-only and a rerun never strands testnet funds.
const actorsPath = `${HOME}/workspace/qday-aevum/keys/v2-actors.json`;
let actorKeys;
if (existsSync(actorsPath)) actorKeys = JSON.parse(readFileSync(actorsPath, "utf8"));
else {
  actorKeys = { C: generatePrivateKey(), D: generatePrivateKey(), E: generatePrivateKey(), F: generatePrivateKey() };
  writeFileSync(actorsPath, JSON.stringify(actorKeys, null, 2), { mode: 0o600 });
}
const C = privateKeyToAccount(actorKeys.C), D = privateKeyToAccount(actorKeys.D);
const E = privateKeyToAccount(actorKeys.E), F = privateKeyToAccount(actorKeys.F);
let agentA; // registered fresh in step 3 (a revoked/spent agent cannot be reused)
const wallet = (account) => createWalletClient({ account, chain, transport: http(RPC) });

const abi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt) returns (bytes32)",
  "function pay(bytes32 invoiceId, uint256 amount)",
  "function cancelInvoice(bytes32 invoiceId)",
  "function registerName(string name)",
  "function nameOf(address merchant) view returns (string)",
  "function registerAgent(string name, address agentAddress, uint256 spendLimit, uint64 expiry)",
  "function revokeAgent(address agentAddress)",
  "function setAgentPayee(address agent, address merchant, bool allowed)",
  "function setAgentAllowlistOnly(address agent, bool only)",
  "function payBatch(bytes32[] invoiceIds)",
  "function payBatchAsAgent(bytes32[] invoiceIds, address agentAddress)",
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function netSetHash(bytes32[] invoiceIds, address[] payers) view returns (bytes32)",
  "function settleNet(bytes32[] invoiceIds, address[] payers, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "function settleNetAsAgent(bytes32[] invoiceIds, address[] payers, address agentAddress, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "function anchorAttestation(bytes32 invoiceId, bytes32 hash)",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function spentOf(address agentAddress) view returns (uint256)",
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo, bytes32 pqAttestationHash))",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
  "event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)",
]);
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const results = [];
const rec = (step, data) => { results.push({ step, ...data }); console.log(step, JSON.stringify(data)); };
const U = (x) => BigInt(Math.round(x * 1e6)); // tUSD8 units
const bal = (a) => pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a] });
const status = async (id) => Number(await pub.readContract({ address: V2, abi, functionName: "statusOf", args: [id] }));

async function send(account, call) {
  const w = wallet(account);
  // Aevum's eth_estimateGas badly underestimates netting/batch calls (a 3-invoice
  // settleNet estimated ~53k but needs >159k), so floor the gas limit for them.
  // Only gasUsed is charged, so a generous limit costs nothing extra.
  const FLOORS = { settleNet: 2000000n, settleNetAsAgent: 2000000n, payBatch: 1500000n, payBatchAsAgent: 1500000n };
  const est = await pub.estimateGas({ ...call, account: account.address });
  const floor = FLOORS[call.functionName] ?? 600000n;
  const gas = est * 3n > floor ? est * 3n : floor;
  const hash = await w.writeContract({ ...call, type: "legacy", gas });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber, logs: rc.logs };
}
/** Broadcast a tx expected to revert; returns the failed receipt + simulated reason. */
async function attack(account, call) {
  let reason = "";
  try {
    await pub.simulateContract({ ...call, account: account.address });
    reason = "SIMULATION SUCCEEDED (unexpected!)";
  } catch (e) {
    reason = (e.shortMessage || e.message || "").slice(0, 160);
  }
  const w = wallet(account);
  const hash = await w.sendTransaction({
    to: call.address, data: encodeFunctionData(call), type: "legacy", gas: 1000000n,
  });
  const rc = await pub.waitForTransactionReceipt({ hash });
  return { hash, status: rc.status, gasUsed: rc.gasUsed.toString(), block: rc.blockNumber.toString(), reason };
}
async function createInvoice(account, amount, memo) {
  const { hash, logs, gasUsed, block } = await send(account, {
    address: V2, abi, functionName: "createInvoice", args: [amount, memo, 0n],
  });
  const [log] = parseEventLogs({ abi, logs, eventName: "InvoiceCreated" });
  return { id: log.args.invoiceId, hash, gasUsed, block };
}
const approve = (account, amount) => send(account, { address: TUSD8, abi: erc20, functionName: "approve", args: [V2, amount] });

async function signConsent(account, setHash, maxDebit, expiry) {
  const signature = await account.signTypedData({
    domain: { name: "AevumPayV2", version: "1", chainId: 44005, verifyingContract: V2 },
    types: { NetConsent: [
      { name: "setHash", type: "bytes32" },
      { name: "maxDebit", type: "uint256" },
      { name: "expiry", type: "uint256" },
    ] },
    primaryType: "NetConsent",
    message: { setHash, maxDebit, expiry },
  });
  return { consent: { setHash, maxDebit, expiry }, signature };
}
const nowSec = () => BigInt(Math.floor(Date.now() / 1000));

// ---- 0. setup: rebalance + fund actors ----
// tUSD8 supply is faucet-limited (no open mint), so amounts are scaled to fit
// the ~2.0 tUSD8 the test wallets hold; the buyer rebalances the deployer first.
if ((await bal(deployer.address)) < U(1.2) && (await bal(buyer.address)) > U(0.9)) {
  await send(buyer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [deployer.address, U(1.0)] });
}
for (const [acct, label] of [[buyer, "buyer"], [C, "C"], [D, "D"], [E, "E"], [F, "F"]]) {
  const g = await pub.getBalance({ address: acct.address });
  if (g < 20000000000000000n) {
    const h = await wallet(deployer).sendTransaction({ to: acct.address, value: 30000000000000000n, type: "legacy", gas: 60000n });
    await pub.waitForTransactionReceipt({ hash: h });
  }
  const t = await bal(acct.address);
  const target = label === "buyer" ? U(0.40) : U(0.10);
  if (t < target) await send(deployer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [acct.address, target - t] });
}
rec("setup", { deployer: deployer.address, buyer: buyer.address, C: C.address, deployerTUSD8: formatUnits(await bal(deployer.address), 6) });

// ---- merchant names (confirmation of payee) ----
for (const [acct, name] of [[deployer, "modtdoctor"], [buyer, "buyer-shop"]]) {
  try {
    const r = await send(acct, { address: V2, abi, functionName: "registerName", args: [name] });
    rec(`registerName ${name}`, { tx: r.hash, gas: r.gasUsed.toString() });
  } catch (e) { rec(`registerName ${name}`, { note: `skipped: ${(e.shortMessage || e.message).slice(0, 80)}` }); }
}

// ---- 1. zero-move 3-party cycle ----
const i1 = await createInvoice(deployer, U(0.10), "Netting cycle A->B");
const i2 = await createInvoice(buyer, U(0.10), "Netting cycle B->C");
const i3 = await createInvoice(C, U(0.10), "Netting cycle C->A");
const cycleIds = [i1.id, i2.id, i3.id];
const cyclePayers = [buyer.address, C.address, deployer.address];
const prev1 = await pub.readContract({ address: V2, abi, functionName: "previewNet", args: [cycleIds, cyclePayers] });
const balBefore = { d: await bal(deployer.address), b: await bal(buyer.address), c: await bal(C.address) };
const settle1 = await send(deployer, { address: V2, abi, functionName: "settleNet", args: [cycleIds, cyclePayers, [], []] });
const balAfter = { d: await bal(deployer.address), b: await bal(buyer.address), c: await bal(C.address) };
rec("cycle-netting-zero-move", {
  previewGross: prev1[2].toString(), previewNetMoved: prev1[3].toString(),
  tx: settle1.hash, gas: settle1.gasUsed.toString(), block: settle1.block.toString(),
  statuses: [await status(i1.id), await status(i2.id), await status(i3.id)],
  balancesUnchanged: balBefore.d === balAfter.d && balBefore.b === balAfter.b && balBefore.c === balAfter.c,
  contractBalance: (await bal(V2)).toString(),
});

// ---- 2. asymmetric bilateral netting ----
const j1 = await createInvoice(buyer, U(0.20), "Asymmetric: deployer owes buyer 0.20");
const j2 = await createInvoice(deployer, U(0.08), "Asymmetric: buyer owes deployer 0.08");
const asymIds = [j1.id, j2.id];
const asymPayers = [deployer.address, buyer.address];
const setHash2 = await pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [asymIds, asymPayers] });
await approve(deployer, U(0.12));
const consent2 = await signConsent(deployer, setHash2, U(0.12), nowSec() + 3600n);
const bBefore2 = await bal(buyer.address);
const settle2 = await send(buyer, { address: V2, abi, functionName: "settleNet", args: [asymIds, asymPayers, [consent2.consent], [consent2.signature]] });
rec("asymmetric-netting", {
  tx: settle2.hash, gas: settle2.gasUsed.toString(), block: settle2.block.toString(),
  buyerDelta: formatUnits((await bal(buyer.address)) - bBefore2, 6),
  statuses: [await status(j1.id), await status(j2.id)],
});

// ---- 3. agent netting with mixed consents ----
const expiry = nowSec() + 7n * 86400n;
// Fresh agent per run: a name/address from an earlier run may be spent or revoked.
let reg;
for (let n = 1; ; n++) {
  const name = n === 1 ? "netting-agent" : `netting-agent-${n}`;
  const cand = privateKeyToAccount(generatePrivateKey());
  const h = await wallet(deployer).sendTransaction({ to: cand.address, value: 30000000000000000n, type: "legacy", gas: 60000n });
  await pub.waitForTransactionReceipt({ hash: h });
  try {
    reg = await send(deployer, { address: V2, abi, functionName: "registerAgent", args: [name, cand.address, U(0.40), expiry] });
    agentA = cand;
    rec("agent-registered", { name, agent: cand.address, tx: reg.hash });
    break;
  } catch (e) { if (n > 6) throw e; }
}
await approve(deployer, U(0.40));
const k1 = await createInvoice(buyer, U(0.16), "Agent netting: owner owes buyer 0.16");
const k2 = await createInvoice(deployer, U(0.04), "Agent netting: buyer owes owner 0.04");
const k3 = await createInvoice(C, U(0.18), "Agent netting: buyer owes C 0.18");
const agentIds = [k1.id, k2.id, k3.id];
const agentPayers = [deployer.address, buyer.address, buyer.address];
const setHash3 = await pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [agentIds, agentPayers] });
await approve(buyer, U(0.06));
const consent3 = await signConsent(buyer, setHash3, U(0.06), nowSec() + 3600n);
const settle3 = await send(agentA, { address: V2, abi, functionName: "settleNetAsAgent", args: [agentIds, agentPayers, agentA.address, [consent3.consent], [consent3.signature]] });
rec("agent-netting", {
  registerTx: reg.hash, tx: settle3.hash, gas: settle3.gasUsed.toString(), block: settle3.block.toString(),
  agentSpent: formatUnits(await pub.readContract({ address: V2, abi, functionName: "spentOf", args: [agentA.address] }), 6),
  statuses: [await status(k1.id), await status(k2.id), await status(k3.id)],
});

// ---- 4. payBatch vs individual pays (gas) ----
const batchIds = [], singleIds = [];
for (let i = 0; i < 5; i++) batchIds.push((await createInvoice(buyer, U(0.02), `Batch ${i + 1}`)).id);
for (let i = 0; i < 5; i++) singleIds.push((await createInvoice(buyer, U(0.02), `Single ${i + 1}`)).id);
await approve(deployer, U(0.20));
const batch = await send(deployer, { address: V2, abi, functionName: "payBatch", args: [batchIds] });
let singlesGas = 0n; const singleTxs = [];
for (const id of singleIds) {
  const r = await send(deployer, { address: V2, abi, functionName: "pay", args: [id, U(0.02)] });
  singlesGas += r.gasUsed; singleTxs.push(r.hash);
}
rec("payBatch-vs-singles", {
  batchTx: batch.hash, batchGas: batch.gasUsed.toString(),
  singlesGas: singlesGas.toString(), singleTxs,
  savedPct: (100 - Number((batch.gasUsed * 100n) / singlesGas)).toFixed(1),
});

// ---- 5. agent batch ----
// Step 4's approve reset (not added to) the allowance and batch+singles consumed
// it all; re-approve so the agent rails have room.
await approve(deployer, U(0.40));
const abIds = [];
for (let i = 0; i < 3; i++) abIds.push((await createInvoice(buyer, U(0.02), `Agent batch ${i + 1}`)).id);
const ab = await send(agentA, { address: V2, abi, functionName: "payBatchAsAgent", args: [abIds, agentA.address] });
rec("agent-batch", {
  tx: ab.hash, gas: ab.gasUsed.toString(),
  agentSpent: formatUnits(await pub.readContract({ address: V2, abi, functionName: "spentOf", args: [agentA.address] }), 6),
});

// ---- 6. payee allowlist ----
await send(deployer, { address: V2, abi, functionName: "setAgentAllowlistOnly", args: [agentA.address, true] });
await send(deployer, { address: V2, abi, functionName: "setAgentPayee", args: [agentA.address, buyer.address, true] });
const cInv = await createInvoice(C, U(0.02), "Allowlist test: C invoice");
const allowBlock = await attack(agentA, { address: V2, abi, functionName: "payBatchAsAgent", args: [[cInv.id], agentA.address] });
rec("attack-allowlist-block", allowBlock);
await send(deployer, { address: V2, abi, functionName: "setAgentPayee", args: [agentA.address, C.address, true] });
const allowOk = await send(agentA, { address: V2, abi, functionName: "payBatchAsAgent", args: [[cInv.id], agentA.address] });
await send(deployer, { address: V2, abi, functionName: "setAgentAllowlistOnly", args: [agentA.address, false] });
rec("allowlist-allow-after-add", { tx: allowOk.hash, gas: allowOk.gasUsed.toString() });

// ---- 7. ML-DSA attestation anchor ----
const pqInv = await createInvoice(deployer, U(0.02), "PQ-attested invoice");
const terms = ["AevumPay invoice attestation", "chainId:44005", `contract:${V2.toLowerCase()}`,
  `invoiceId:${pqInv.id.toLowerCase()}`, `creator:${deployer.address.toLowerCase()}`,
  "amount:20000", "memo:PQ-attested invoice", "dueAt:0"].join("\n");
const { publicKey, secretKey } = ml_dsa65.keygen();
const sig = ml_dsa65.sign(secretKey, new TextEncoder().encode(terms));
const pqHash = keccak256(toHex(sig));
const anchor = await send(deployer, { address: V2, abi, functionName: "anchorAttestation", args: [pqInv.id, pqHash] });
const pqOk = ml_dsa65.verify(publicKey, new TextEncoder().encode(terms), sig);
const onChain = await pub.readContract({ address: V2, abi, functionName: "invoiceOf", args: [pqInv.id] });
rec("pq-attestation", {
  invoiceId: pqInv.id, tx: anchor.hash, gas: anchor.gasUsed.toString(),
  attestationHash: pqHash, offchainVerify: pqOk, onchainHashMatches: onChain.pqAttestationHash === pqHash,
  publicKey: toHex(publicKey), signature: toHex(sig), terms,
});

// ---- 8. swarm: 10 epochs, 6-actor ring + rotating asymmetric pair ----
const actors = [deployer, buyer, C, D, E, F];
let swarmPayments = 0, swarmTxs = 0, swarmGas = 0n, swarmGross = 0n, swarmNet = 0n;
for (let epoch = 0; epoch < 10; epoch++) {
  const ids = [], payers = [];
  for (let i = 0; i < 6; i++) {
    const creator = actors[i], payer = actors[(i + 1) % 6];
    ids.push((await createInvoice(creator, U(0.01), `Swarm epoch ${epoch + 1} ring ${i + 1}`)).id);
    payers.push(payer.address); swarmTxs++;
  }
  const r = await send(deployer, { address: V2, abi, functionName: "settleNet", args: [ids, payers, [], []] });
  swarmPayments += 6; swarmTxs++; swarmGas += r.gasUsed; swarmGross += U(0.06);
  const a = actors[epoch % 6], b = actors[(epoch + 1) % 6];
  const x1 = await createInvoice(b, U(0.015), `Swarm epoch ${epoch + 1} asym A`);
  const x2 = await createInvoice(a, U(0.005), `Swarm epoch ${epoch + 1} asym B`);
  const sh = await pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [[x1.id, x2.id], [a.address, b.address]] });
  await approve(a, U(0.01));
  const cs = await signConsent(a, sh, U(0.01), nowSec() + 3600n);
  const r2 = await send(b, { address: V2, abi, functionName: "settleNet", args: [[x1.id, x2.id], [a.address, b.address], [cs.consent], [cs.signature]] });
  swarmPayments += 2; swarmTxs += 3; swarmGas += r2.gasUsed; swarmGross += U(0.02); swarmNet += U(0.01);
}
rec("swarm", {
  epochs: 10, paymentsSettled: swarmPayments, settlementTxs: 20,
  grossTUSD8: formatUnits(swarmGross, 6), netMovedTUSD8: formatUnits(swarmNet, 6),
  settleGas: swarmGas.toString(), contractBalance: (await bal(V2)).toString(),
});

// ---- 9. live attacks (broadcast, expect revert) ----
// a1 forged consent: C signs deployer's consent
const f1 = await createInvoice(buyer, U(0.05), "Attack: forged consent");
const f2 = await createInvoice(deployer, U(0.02), "Attack: forged consent pair");
const shF = await pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [[f1.id, f2.id], [deployer.address, buyer.address]] });
const forged = await signConsent(C, shF, U(0.03), nowSec() + 3600n);
rec("attack-forged-consent", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [forged.consent], [forged.signature]] }));
// a2 wrong setHash
const wrongHash = await signConsent(deployer, keccak256(toHex("other-set")), U(0.03), nowSec() + 3600n);
rec("attack-wrong-sethash", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [wrongHash.consent], [wrongHash.signature]] }));
// a3 expired consent
const expired = await signConsent(deployer, shF, U(0.03), nowSec() - 60n);
rec("attack-expired-consent", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [expired.consent], [expired.signature]] }));
// a4 maxDebit too low
const lowDebit = await signConsent(deployer, shF, U(0.01), nowSec() + 3600n);
rec("attack-maxdebit-low", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [lowDebit.consent], [lowDebit.signature]] }));
// a5 duplicate invoice
rec("attack-duplicate-invoice", await attack(deployer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f1.id], [deployer.address, deployer.address], [], []] }));
// a6 cancelled invoice in set
const cx = await createInvoice(deployer, U(0.03), "Attack: cancelled in set");
await send(deployer, { address: V2, abi, functionName: "cancelInvoice", args: [cx.id] });
rec("attack-cancelled-in-set", await attack(deployer, { address: V2, abi, functionName: "settleNet", args: [[cx.id, f2.id], [buyer.address, buyer.address], [], []] }));
// a7 insufficient allowance -> atomic (invoices must stay Open)
await approve(deployer, 0n);
const goodConsent = await signConsent(deployer, shF, U(0.03), nowSec() + 3600n);
rec("attack-no-allowance", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [goodConsent.consent], [goodConsent.signature]] }));
rec("atomicity-after-no-allowance", { f1Status: await status(f1.id), f2Status: await status(f2.id) });
await approve(deployer, U(0.10));
// a8 agent over-limit netting (agent spent so far 0.16+0.06+0.02=0.24 of 0.40; gross 0.20 exceeds)
const o1 = await createInvoice(buyer, U(0.20), "Attack: agent over-limit netting");
const o2 = await createInvoice(deployer, U(0.196), "Attack: agent over-limit pair");
rec("attack-agent-overlimit-netting", await attack(agentA, { address: V2, abi, functionName: "settleNetAsAgent", args: [[o1.id, o2.id], [deployer.address, buyer.address], agentA.address, [], []] }));
// a9 replay: settle f1/f2 honestly, then replay
const honest = await send(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [goodConsent.consent], [goodConsent.signature]] });
rec("honest-settle-after-attacks", { tx: honest.hash, gas: honest.gasUsed.toString() });
rec("attack-replay-settle", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[f1.id, f2.id], [deployer.address, buyer.address], [goodConsent.consent], [goodConsent.signature]] }));
// a10 payBatch including a paid invoice
rec("attack-batch-paid-invoice", await attack(deployer, { address: V2, abi, functionName: "payBatch", args: [[f1.id]] }));
// a11 double attestation anchor
rec("attack-double-anchor", await attack(deployer, { address: V2, abi, functionName: "anchorAttestation", args: [pqInv.id, pqHash] }));
// a12 register taken merchant name
rec("attack-name-taken", await attack(C, { address: V2, abi, functionName: "registerName", args: ["modtdoctor"] }));
// a13 settleNet with one invoice
rec("attack-set-too-small", await attack(deployer, { address: V2, abi, functionName: "settleNet", args: [[o1.id], [deployer.address], [], []] }));
// a14 malleable consent signature (s -> n - s)
const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const sigBytes = Buffer.from(goodConsent.signature.slice(2), "hex");
const sVal = BigInt(`0x${sigBytes.subarray(32, 64).toString("hex")}`);
const vVal = sigBytes[64];
const mal = Buffer.concat([sigBytes.subarray(0, 32), Buffer.from((N - sVal).toString(16).padStart(64, "0"), "hex"), Buffer.from([vVal === 27 ? 28 : 27])]);
const m1 = await createInvoice(buyer, U(0.04), "Attack: malleable consent");
const m2 = await createInvoice(deployer, U(0.01), "Attack: malleable pair");
const shM = await pub.readContract({ address: V2, abi, functionName: "netSetHash", args: [[m1.id, m2.id], [deployer.address, buyer.address]] });
const goodM = await signConsent(deployer, shM, U(0.03), nowSec() + 3600n);
const mSig = Buffer.from(goodM.signature.slice(2), "hex");
const mS = BigInt(`0x${mSig.subarray(32, 64).toString("hex")}`);
const malSig = toHex(Buffer.concat([mSig.subarray(0, 32), Buffer.from((N - mS).toString(16).padStart(64, "0"), "hex"), Buffer.from([mSig[64] === 27 ? 28 : 27])]));
rec("attack-malleable-consent", await attack(buyer, { address: V2, abi, functionName: "settleNet", args: [[m1.id, m2.id], [deployer.address, buyer.address], [goodM.consent], [malSig]] }));
// a15 revoked agent netting
await send(deployer, { address: V2, abi, functionName: "revokeAgent", args: [agentA.address] });
rec("attack-revoked-agent-netting", await attack(agentA, { address: V2, abi, functionName: "settleNetAsAgent", args: [[o1.id, o2.id], [deployer.address, buyer.address], agentA.address, [], []] }));

rec("final", {
  contractBalance: (await bal(V2)).toString(),
  deployerTUSD8: formatUnits(await bal(deployer.address), 6),
  buyerTUSD8: formatUnits(await bal(buyer.address), 6),
  headBlock: (await pub.getBlockNumber()).toString(),
});

writeFileSync(new URL("../tools/v2-testnet-results.json", import.meta.url), JSON.stringify(results, null, 2));
console.log("\nWrote tools/v2-testnet-results.json with", results.length, "records.");
