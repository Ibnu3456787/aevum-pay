#!/usr/bin/env node
/**
 * AevumPayV4 live attack campaign (5 Dec 2026): 220+ attack transactions
 * broadcast as REAL transactions against the deployed AevumPayV4 +
 * AevumSubscriptions on chain 44005. Every attack must mine with status 0
 * (reverted) and a named error; genuine control transactions interleaved in
 * the same run must succeed. Record -> ../tools/v4-attack-results.json
 *
 * Method: each attack is first simulated (eth_call) to capture the expected
 * revert, then broadcast raw with an explicit gas limit so it mines as a
 * failed transaction anyone can open in the explorer. Testnet only.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseEventLogs, encodeFunctionData, keccak256, decodeErrorResult } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = process.env.AEVUM_RPC || "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const deploy = JSON.parse(readFileSync(new URL("../tools/v4-deploy.json", import.meta.url), "utf8"));
const V4 = deploy.aevumPayV4.address;
const SUBS = deploy.aevumSubscriptions.address;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

const v4Abi = JSON.parse(readFileSync(new URL("../contracts/out/AevumPayV4.sol/AevumPayV4.json", import.meta.url), "utf8")).abi;
const subsAbi = JSON.parse(readFileSync(new URL("../contracts/out/AevumSubscriptions.sol/AevumSubscriptions.json", import.meta.url), "utf8")).abi;
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const demo = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v3-demo.json`, "utf8"));
const sdk = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/sdk-examples.json`, "utf8"));
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v4-funder.json`, "utf8")).private_key);
// Persist stranger keys across runs so reruns do not re-fund fresh wallets.
const strangerPath = `${HOME}/workspace/qday-aevum/keys/atk-strangers.json`;
const strangerKeys = existsSync(strangerPath)
  ? JSON.parse(readFileSync(strangerPath, "utf8"))
  : (() => { const k = { stranger: generatePrivateKey(), stranger2: generatePrivateKey() }; writeFileSync(strangerPath, JSON.stringify(k), { mode: 0o600 }); return k; })();
const A = {
  owner: privateKeyToAccount(demo.owner),
  agent: privateKeyToAccount(demo.agent),
  sub: privateKeyToAccount(demo.sub),
  guardian: privateKeyToAccount(demo.guardian),
  merchant: privateKeyToAccount(demo.merchant),
  merchant2: privateKeyToAccount(sdk.merchant),
  payer: privateKeyToAccount(sdk.customer),
  partyA: privateKeyToAccount(sdk.partyA),
  partyB: privateKeyToAccount(sdk.partyB),
  partyC: privateKeyToAccount(sdk.partyC),
  partyD: privateKeyToAccount(sdk.partyD),
  stranger: privateKeyToAccount(strangerKeys.stranger),
  stranger2: privateKeyToAccount(strangerKeys.stranger2),
};

const results = { contract: V4, subscriptions: SUBS, chainId: 44005, attacks: [], genuine: [], startedAt: new Date().toISOString() };
const save = () => writeFileSync(new URL("../tools/v4-attack-results.json", import.meta.url), JSON.stringify(results, null, 2));
let attackN = 0;
let genuineN = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TRANSIENT = /timed out|timeout|fetch failed|ECONN|socket|502|503|504|429|Invalid parameters/i;
async function withRetry(fn, label) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      const m = `${e.shortMessage || ""} ${e.message || ""} ${e.details || ""}`;
      if (/insufficient funds/i.test(m)) throw e;
      if (/reverted/i.test(m)) throw e;
      if (i >= 6 || !TRANSIENT.test(m)) throw e;
      console.log(`retry ${label} (${i + 1}): ${m.slice(0, 80)}`);
      await sleep(3000 * (i + 1));
    }
  }
}

async function broadcast(account, to, data, gas) {
  const nonce = await withRetry(() => pub.getTransactionCount({ address: account.address, blockTag: "pending" }), "nonce");
  const raw = await account.signTransaction({ to, data, gas, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  for (let i = 0; ; i++) {
    try { await pub.sendRawTransaction({ serializedTransaction: raw }); break; }
    catch (e) {
      const m = `${e.shortMessage || ""} ${e.message || ""} ${e.details || ""}`;
      if (/insufficient funds/i.test(m)) throw e;
      if (/already known|already imported|nonce too low/i.test(m)) break;
      if (i >= 6 || !TRANSIENT.test(m)) throw e;
      await sleep(3000 * (i + 1));
    }
  }
  return withRetry(() => pub.waitForTransactionReceipt({ hash, timeout: 240000 }), "receipt");
}

async function genuine(name, account, call, gasFloor = 400_000n) {
  console.log(`genuine: ${name}`);
  const data = encodeFunctionData(call);
  await withRetry(() => pub.simulateContract({ ...call, account: account.address }), `simulate ${name}`);
  const est = await withRetry(() => pub.estimateGas({ to: call.address, data, account: account.address }), `estimate ${name}`);
  const rc = await broadcast(account, call.address, data, est * 2n > gasFloor ? est * 2n : gasFloor);
  if (rc.status !== "success") throw new Error(`genuine tx reverted (${name}): ${rc.transactionHash}`);
  genuineN++;
  results.genuine.push({ n: genuineN, name, tx: rc.transactionHash, block: Number(rc.blockNumber) });
  save();
  return rc;
}

function errorName(e, abi) {
  const data = e?.data ?? e?.cause?.data ?? e?.cause?.cause?.data;
  if (typeof data === "string" && data.startsWith("0x")) {
    try { return decodeErrorResult({ abi, data }).errorName; } catch { return data.slice(0, 10); }
  }
  const m = `${e.shortMessage || ""} ${e.message || ""}`;
  const named = m.match(/reverted with the following reason:\s*([A-Za-z0-9_]+)/) || m.match(/custom error '?([A-Za-z0-9_]+)/);
  return named ? named[1] : m.slice(0, 80);
}

async function attack(category, name, account, call, gas = 900_000n) {
  attackN++;
  let expected = "unknown";
  try {
    await withRetry(() => pub.simulateContract({ ...call, account: account.address }), `attack-sim ${name}`);
    expected = "SIMULATION-SUCCEEDED";
  } catch (e) {
    expected = errorName(e, call.abi);
  }
  const data = encodeFunctionData(call);
  const rc = await broadcast(account, call.address, data, gas);
  const refused = rc.status === "reverted";
  results.attacks.push({ n: attackN, category, name, tx: rc.transactionHash, block: Number(rc.blockNumber), error: expected, refused });
  save();
  console.log(`${refused ? "🛡" : "💥"} #${attackN} [${category}] ${name} -> ${expected} (${rc.transactionHash.slice(0, 12)}…)`);
  if (!refused) throw new Error(`ATTACK SUCCEEDED (not refused): ${name} tx=${rc.transactionHash}`);
  return rc;
}

const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });
const V = (functionName, args) => ({ address: V4, abi: v4Abi, functionName, args });
const S = (functionName, args) => ({ address: SUBS, abi: subsAbi, functionName, args });
const T = (functionName, args) => ({ address: TUSD8, abi: erc20, functionName, args });

async function fund(account, tusd8Target = 20_000n) {
  const gas = await pub.getBalance({ address: account.address });
  if (gas < 300_000_000_000_000n) {
    const nonce = await withRetry(() => pub.getTransactionCount({ address: buyer.address, blockTag: "pending" }), "fund nonce");
    const raw = await buyer.signTransaction({ to: account.address, value: 300_000_000_000_000n - gas, data: "0x", gas: 60_000n, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
    await withRetry(async () => { try { return await pub.sendRawTransaction({ serializedTransaction: raw }); } catch (e) { if (/already known|already imported|nonce too low/i.test(`${e.shortMessage || ""} ${e.message || ""}`)) return keccak256(raw); throw e; } }, "fund send");
    await withRetry(() => pub.waitForTransactionReceipt({ hash: keccak256(raw) }), "fund receipt");
  }
  const bal = await read(TUSD8, erc20, "balanceOf", [account.address]);
  if (bal < tusd8Target) await genuine(`fund ${account.address.slice(0, 8)}`, buyer, T("transfer", [account.address, tusd8Target - bal]));
}

async function mkInvoice(creator, amount, memo = "atk", dueAt = 0n) {
  const rc = await genuine(`create invoice ${memo}`, creator, V("createInvoice", [amount, memo, dueAt]));
  const [ev] = parseEventLogs({ abi: v4Abi, logs: rc.logs, eventName: "InvoiceCreated" });
  return ev.args.invoiceId;
}

async function signConsent(account, setHash, maxDebit, expiry, malleable = false) {
  let sig = await account.signTypedData({
    domain: { name: "AevumPayV4", version: "1", chainId: 44005, verifyingContract: V4 },
    types: { NetConsent: [{ name: "setHash", type: "bytes32" }, { name: "maxDebit", type: "uint256" }, { name: "expiry", type: "uint256" }] },
    primaryType: "NetConsent",
    message: { setHash, maxDebit, expiry },
  });
  if (malleable) {
    const n = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
    const s = BigInt(`0x${sig.slice(66, 130)}`);
    const v = parseInt(sig.slice(130, 132), 16);
    const s2 = (n - s).toString(16).padStart(64, "0");
    sig = `0x${sig.slice(2, 66)}${s2}${(v === 27 ? 28 : 27).toString(16)}`;
  }
  return sig;
}

async function main() {
  console.log(`attack campaign vs V4 ${V4}`);
  for (const a of Object.values(A)) { if (typeof a === "function") continue; await fund(a); }
  await fund(A.owner, 80_000n);
  await fund(A.payer, 80_000n);
  for (const a of [A.owner, A.payer, A.partyA, A.partyB, A.partyC, A.partyD, A.merchant, A.merchant2]) {
    await genuine("approve V4", a, T("approve", [V4, 2n ** 256n - 1n]));
  }
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
  const now = () => BigInt(Math.floor(Date.now() / 1000));

  // ============ CoP attacks ============
  // Restart state (10 Dec run 5 executed the matured name change live,
  // tx 0x11dcc35e…): merchant is now "modtdoctor-pay", merchant2 is
  // "globex" with a pending "newbrand" change, stranger owns "new_brand",
  // and the "modtdoctor" skeleton is free. stranger2 grabs it first so
  // every lookalike below is refused against a live registration.
  if ((await read(V4, v4Abi, "nameOf", [A.stranger2.address])) !== "modtdoctor") {
    await genuine("stranger2 grabs freed modtdoctor skeleton", A.stranger2, V("registerName", ["modtdoctor"]));
  } else {
    console.log("stranger2 already owns modtdoctor (prior partial run) — grab skipped");
  }
  const lookalikes = ["m0dtd0ctor", "modtd0ctor", "modtdoct0r", "MODTDOCTOR", "ModtDoctor", "modt-doctor", "modt_doctor", "modt.doctor", "modt doctor", "m0dtd0ct0r", "modtd0ct0r", "m0dtdoct0r", "modtdoctor-", "-modtdoctor", "modtdoctor.", "modt..doctor", "modtdoctor__", "MODTDOCT0R", "modtdoctoR", "m0dt-d0ct0r"];
  for (const name of lookalikes) {
    await attack("cop", `lookalike name "${name}"`, A.stranger, V("registerName", [name]));
  }
  await attack("cop", "exact name taken", A.stranger, V("registerName", ["modtdoctor"]));
  for (const bad of ["acme!", "acme#pay", "---", "...", "___", "acme~pay", "acme/pay", "acmé-pay"]) {
    await attack("cop", `invalid name chars "${bad}"`, A.stranger, V("registerName", [bad]));
  }
  await attack("cop", "empty name", A.stranger, V("registerName", [""]));
  await attack("cop", "33-byte name", A.stranger, V("registerName", ["a".repeat(33)]));
  await attack("cop", "execute change with none pending", A.stranger, V("executeNameChange", []));
  // The matured timelock execution itself was proven live in run 5
  // (tx 0x11dcc35e…); merchant now has nothing pending.
  await attack("cop", "execute name change with none pending (after execution)", A.merchant, V("executeNameChange", []));
  await attack("cop", "execute name change again (still none pending)", A.merchant, V("executeNameChange", []));
  check((await read(V4, v4Abi, "nameOf", [A.merchant2.address])) === "globex", "merchant2 is globex (run 5)");
  await attack("cop", "register taken globex by stranger2", A.stranger2, V("registerName", ["globex"]));
  await attack("cop", "change to taken skeleton gl0bex", A.merchant, V("registerName", ["gl0bex"]));
  await attack("cop", "change to taken exact globex", A.merchant, V("registerName", ["globex"]));
  // skeleton grab during timelock (run 5): merchant2's "newbrand" change
  // is still pending inside its 24h timelock and stranger already owns
  // the "new_brand" skeleton.
  const [pendName] = await read(V4, v4Abi, "pendingNameChangeOf", [A.merchant2.address]);
  check(pendName === "newbrand", "merchant2 pending newbrand (run 5)");
  check((await read(V4, v4Abi, "nameOf", [A.stranger.address])) === "new_brand", "stranger owns new_brand (run 5)");
  await attack("cop", "execute change after skeleton grabbed", A.merchant2, V("executeNameChange", [])); // not ready yet (timelock) — still refused
  await attack("cop", "stranger executes merchant2 change", A.stranger, V("executeNameChange", []));

  // ============ Core payment attacks ============
  const inv1 = await mkInvoice(A.merchant, 5_000n, "core-1");
  await attack("core", "pay wrong amount +1", A.payer, V("pay", [inv1, 5_001n]));
  await attack("core", "pay wrong amount -1", A.payer, V("pay", [inv1, 4_999n]));
  await attack("core", "pay zero amount", A.payer, V("pay", [inv1, 0n]));
  await attack("core", "pay double amount", A.payer, V("pay", [inv1, 10_000n]));
  await attack("core", "pay nonexistent invoice", A.payer, V("pay", [keccak256(new TextEncoder().encode("nope")), 5_000n]));
  await attack("core", "refund unpaid invoice", A.merchant, V("refund", [inv1]));
  await attack("core", "refund by stranger", A.stranger, V("refund", [inv1]));
  await attack("core", "cancel by stranger", A.stranger, V("cancelInvoice", [inv1]));
  await genuine("honest pay inv1", A.payer, V("pay", [inv1, 5_000n]));
  await attack("core", "double pay", A.payer, V("pay", [inv1, 5_000n]));
  await attack("core", "cancel paid invoice", A.merchant, V("cancelInvoice", [inv1]));
  await genuine("honest refund inv1", A.merchant, V("refund", [inv1]));
  await attack("core", "double refund", A.merchant, V("refund", [inv1]));
  await attack("core", "pay refunded invoice", A.payer, V("pay", [inv1, 5_000n]));
  const inv2 = await mkInvoice(A.merchant, 3_000n, "core-2");
  await genuine("honest cancel inv2", A.merchant, V("cancelInvoice", [inv2]));
  await attack("core", "pay cancelled invoice", A.payer, V("pay", [inv2, 3_000n]));
  await attack("core", "cancel cancelled invoice", A.merchant, V("cancelInvoice", [inv2]));
  const invExp = await mkInvoice(A.merchant, 1_000n, "core-exp", now() + 25n);
  await sleep(30_000);
  await attack("core", "pay expired invoice", A.payer, V("pay", [invExp, 1_000n]));
  await attack("core", "cancel expired invoice", A.merchant, V("cancelInvoice", [invExp]));
  await attack("core", "create zero-amount invoice", A.merchant, V("createInvoice", [0n, "zero", 0n]));
  await attack("core", "create past-due invoice", A.merchant, V("createInvoice", [1_000n, "past", now() - 10n]));
  await attack("core", "pay with insufficient allowance", A.stranger2, V("pay", [await mkInvoice(A.merchant, 2_000n, "core-3"), 2_000n]));
  const invX = await mkInvoice(A.merchant, 7_000n, "core-x");
  await attack("core", "pay triple amount", A.payer, V("pay", [invX, 21_000n]));
  await attack("core", "pay 1 wei", A.payer, V("pay", [invX, 1n]));
  await attack("core", "pay amount+1000", A.payer, V("pay", [invX, 8_000n]));
  await attack("core", "cancel nonexistent invoice", A.merchant, V("cancelInvoice", [keccak256(new TextEncoder().encode("ghost3"))]));
  await attack("core", "refund nonexistent invoice", A.merchant, V("refund", [keccak256(new TextEncoder().encode("ghost4"))]));
  await attack("core", "refund cancelled invoice", A.merchant, V("refund", [inv2]));
  await genuine("honest pay core-x", A.payer, V("pay", [invX, 7_000n]));
  await attack("core", "refund paid invoice by payer", A.payer, V("refund", [invX]));

  // ============ Agent rail attacks ============
  // Clean up evidence-run agents (v4-helper / v4-sub) so registrations start fresh.
  for (const a of [A.sub, A.agent]) {
    const info = await read(V4, v4Abi, "agentOf", [a.address]);
    if (!info.revoked && info.owner !== "0x0000000000000000000000000000000000000000") await genuine(`cleanup revoke ${a.address.slice(0, 8)}`, A.owner, V("revokeAgent", [a.address]));
  }
  await genuine("register agent atk", A.owner, V("registerAgent", ["atk-agent", A.agent.address, 20_000n, expiry]));
  await attack("agent", "register duplicate agent", A.owner, V("registerAgent", ["atk-agent-2", A.agent.address, 1_000n, expiry]));
  await attack("agent", "register duplicate name", A.owner, V("registerAgent", ["atk-agent", A.stranger.address, 1_000n, expiry]));
  await attack("agent", "register zero limit", A.owner, V("registerAgent", ["zero-limit", A.stranger.address, 0n, expiry]));
  await attack("agent", "register past expiry", A.owner, V("registerAgent", ["past-exp", A.stranger.address, 1_000n, now() - 5n]));
  await attack("agent", "register zero address", A.owner, V("registerAgent", ["zero-addr", "0x0000000000000000000000000000000000000000", 1_000n, expiry]));
  await attack("agent", "register empty name", A.owner, V("registerAgent", ["", A.stranger.address, 1_000n, expiry]));
  const invA = await mkInvoice(A.merchant, 5_000n, "agent-1");
  await attack("agent", "payAsAgent impersonation", A.stranger, V("payAsAgent", [invA, A.agent.address]));
  await attack("agent", "payAsAgent by owner (not agent key)", A.owner, V("payAsAgent", [invA, A.agent.address]));
  await genuine("honest agent pay", A.agent, V("payAsAgent", [invA, A.agent.address]));
  for (const amt of [16_000n, 20_000n, 15_001n]) {
    const inv = await mkInvoice(A.merchant, amt, "agent-over");
    await attack("agent", `agent over limit ${amt}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  await genuine("set allowlist only", A.owner, V("setAgentAllowlistOnly", [A.agent.address, true]));
  await genuine("allowlist merchant", A.owner, V("setAgentPayee", [A.agent.address, A.merchant.address, true]));
  for (const m of [A.merchant2, A.partyA, A.partyB]) {
    const inv = await mkInvoice(m, 1_000n, "agent-allowlist");
    await attack("agent", `allowlist bypass payee ${m.address.slice(0, 8)}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  await attack("agent", "setAgentPayee by stranger", A.stranger, V("setAgentPayee", [A.agent.address, A.stranger.address, true]));
  await attack("agent", "setAllowlistOnly by stranger", A.stranger, V("setAgentAllowlistOnly", [A.agent.address, false]));
  await genuine("allowlist off", A.owner, V("setAgentAllowlistOnly", [A.agent.address, false]));
  const invAE = await mkInvoice(A.merchant, 1_000n, "agent-exp", now() + 25n);
  await sleep(30_000);
  await attack("agent", "agent pays expired invoice", A.agent, V("payAsAgent", [invAE, A.agent.address]));
  const invAC = await mkInvoice(A.merchant, 1_000n, "agent-cancelled");
  await genuine("cancel agent-cancelled", A.merchant, V("cancelInvoice", [invAC]));
  await attack("agent", "agent pays cancelled invoice", A.agent, V("payAsAgent", [invAC, A.agent.address]));
  await attack("agent", "agent pays nonexistent invoice", A.agent, V("payAsAgent", [keccak256(new TextEncoder().encode("ghost5")), A.agent.address]));
  for (const amt of [15_500n, 19_999n, 100_000n]) {
    const inv = await mkInvoice(A.merchant, amt, "agent-over2");
    await attack("agent", `agent over limit (2) ${amt}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  // gasless attacks
  const invG = await mkInvoice(A.merchant, 2_000n, "gasless-1");
  const nonceG = await read(V4, v4Abi, "authorizationNonce", [invG]);
  const sign3009 = (acct, to, value, nonce, validBefore) => acct.signTypedData({
    domain: { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: TUSD8 },
    types: { ReceiveWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    primaryType: "ReceiveWithAuthorization",
    message: { from: acct.address, to, value, validAfter: 0n, validBefore, nonce },
  });
  const split = (sig) => ({ v: parseInt(sig.slice(130, 132), 16), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}` });
  const vb = now() + 3600n;
  const goodSig = split(await sign3009(A.payer, V4, 2_000n, nonceG, vb));
  await attack("gasless", "garbage signature", A.partyD, V("payWithAuthorization", [invG, A.payer.address, 0n, vb, 27, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`]));
  const wrongNonceSig = split(await sign3009(A.payer, V4, 2_000n, keccak256(new TextEncoder().encode("wrong")), vb));
  await attack("gasless", "signature bound to wrong nonce", A.partyD, V("payWithAuthorization", [invG, A.payer.address, 0n, vb, wrongNonceSig.v, wrongNonceSig.r, wrongNonceSig.s]));
  const expiredSig = split(await sign3009(A.payer, V4, 2_000n, nonceG, now() - 10n));
  await attack("gasless", "expired authorization", A.partyD, V("payWithAuthorization", [invG, A.payer.address, 0n, now() - 10n, expiredSig.v, expiredSig.r, expiredSig.s]));
  await genuine("honest gasless pay", A.partyD, V("payWithAuthorization", [invG, A.payer.address, 0n, vb, goodSig.v, goodSig.r, goodSig.s]));
  await attack("gasless", "replay gasless authorization", A.partyD, V("payWithAuthorization", [invG, A.payer.address, 0n, vb, goodSig.v, goodSig.r, goodSig.s]));
  // agent gasless: pre-signed then revoke
  const invAG = await mkInvoice(A.merchant, 2_000n, "agent-gasless");
  const nonceAG = await read(V4, v4Abi, "authorizationNonce", [invAG]);
  const agSig = split(await sign3009(A.owner, V4, 2_000n, nonceAG, vb));
  await genuine("honest agent gasless", A.partyD, V("payAsAgentWithAuthorization", [invAG, A.agent.address, A.owner.address, 0n, vb, agSig.v, agSig.r, agSig.s]));
  const invAG2 = await mkInvoice(A.merchant, 2_000n, "agent-gasless-2");
  const nonceAG2 = await read(V4, v4Abi, "authorizationNonce", [invAG2]);
  const agSig2 = split(await sign3009(A.owner, V4, 2_000n, nonceAG2, vb));
  await genuine("revoke agent", A.owner, V("revokeAgent", [A.agent.address]));
  await attack("agent", "revoked agent pays", A.agent, V("payAsAgent", [invAG2, A.agent.address]));
  await attack("gasless", "pre-signed agent gasless after revoke", A.partyD, V("payAsAgentWithAuthorization", [invAG2, A.agent.address, A.owner.address, 0n, vb, agSig2.v, agSig2.r, agSig2.s]));
  await attack("agent", "revoke already-revoked agent", A.owner, V("revokeAgent", [A.agent.address]));
  await attack("agent", "revoke by stranger", A.stranger, V("revokeAgent", [A.agent.address]));
  await genuine("re-register agent", A.owner, V("registerAgent", ["atk-agent", A.agent.address, 20_000n, expiry]));

  // ============ Delegation + guardian attacks ============
  await genuine("register sub", A.owner, V("registerSubAgent", [A.agent.address, "atk-sub", A.sub.address, 8_000n, expiry]));
  await attack("delegation", "sub limit exceeds parent remaining", A.owner, V("registerSubAgent", [A.agent.address, "atk-sub2", A.stranger.address, 25_000n, expiry]));
  await attack("delegation", "sub expiry exceeds parent", A.owner, V("registerSubAgent", [A.agent.address, "atk-sub3", A.stranger.address, 1_000n, expiry + 1000n]));
  await attack("delegation", "sub registration by stranger", A.stranger, V("registerSubAgent", [A.agent.address, "atk-sub4", A.stranger2.address, 1_000n, expiry]));
  const invS = await mkInvoice(A.merchant, 3_000n, "sub-1");
  await genuine("honest sub pay (chain debit)", A.sub, V("payAsAgent", [invS, A.sub.address]));
  const invS2 = await mkInvoice(A.merchant, 6_000n, "sub-2");
  await attack("delegation", "sub over own limit", A.sub, V("payAsAgent", [invS2, A.sub.address]));
  await genuine("set guardian", A.owner, V("setAgentGuardian", [A.agent.address, A.guardian.address]));
  const invG2 = await mkInvoice(A.merchant, 1_000n, "guardian-1");
  await attack("guardian", "guardian tries to pay as agent", A.guardian, V("payAsAgent", [invG2, A.agent.address]));
  await attack("guardian", "guardian tries to set allowlist", A.guardian, V("setAgentPayee", [A.agent.address, A.stranger.address, true]));
  await attack("guardian", "guardian tries to set auto limit", A.guardian, V("setAgentAutoApproveLimit", [A.agent.address, 999_999n]));
  await attack("guardian", "guardian tries to set guardian", A.guardian, V("setAgentGuardian", [A.agent.address, A.stranger.address]));
  await genuine("guardian kill-switch", A.guardian, V("revokeAgent", [A.agent.address]));
  const invS3 = await mkInvoice(A.merchant, 1_000n, "sub-3");
  await attack("delegation", "sub pays after parent killed", A.sub, V("payAsAgent", [invS3, A.sub.address]));
  await genuine("re-register agent 2", A.owner, V("registerAgent", ["atk-agent", A.agent.address, 50_000n, expiry]));
  // Parent revoke blocks sub payments via the ancestor chain but does not
  // clear the sub's registration record — revoke it explicitly first.
  const subInfo = await read(V4, v4Abi, "agentOf", [A.sub.address]);
  if (!subInfo.revoked && subInfo.owner !== "0x0000000000000000000000000000000000000000") {
    await genuine("revoke sub record before re-register", A.owner, V("revokeAgent", [A.sub.address]));
  }
  await genuine("re-register sub", A.owner, V("registerSubAgent", [A.agent.address, "atk-sub", A.sub.address, 30_000n, expiry]));
  // depth cap: chain sub->sub2->sub3->sub4->sub5 (depth 5 must fail)
  const chainAgents = [A.partyA, A.partyB, A.partyC, A.partyD];
  let parent = A.sub;
  for (let d = 1; d <= 3; d++) {
    const dinfo = await read(V4, v4Abi, "agentOf", [chainAgents[d - 1].address]);
    if (!dinfo.revoked && dinfo.owner !== "0x0000000000000000000000000000000000000000") {
      await genuine(`revoke depth ${d + 1} record (prior run)`, A.owner, V("revokeAgent", [chainAgents[d - 1].address]));
    }
    await genuine(`register depth ${d + 1}`, A.owner, V("registerSubAgent", [parent.address, `depth-${d}`, chainAgents[d - 1].address, 5_000n, expiry]));
    parent = chainAgents[d - 1];
  }
  await attack("delegation", "depth cap exceeded (depth 5)", A.owner, V("registerSubAgent", [parent.address, "depth-5", A.stranger.address, 1_000n, expiry]));

  // ============ Approval queue attacks ============
  await genuine("set auto limit 2000", A.owner, V("setAgentAutoApproveLimit", [A.agent.address, 2_000n]));
  await attack("approval", "set auto limit by stranger", A.stranger, V("setAgentAutoApproveLimit", [A.agent.address, 999_999n]));
  await attack("approval", "set auto limit by guardian", A.guardian, V("setAgentAutoApproveLimit", [A.agent.address, 999_999n]));
  for (const amt of [2_001n, 3_000n, 5_000n, 10_000n, 49_999n]) {
    const inv = await mkInvoice(A.merchant, amt, "appr-direct");
    await attack("approval", `direct pay above auto limit ${amt}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  const invB1 = await mkInvoice(A.merchant, 1_000n, "appr-batch-small");
  const invB2 = await mkInvoice(A.merchant, 5_000n, "appr-batch-big");
  await attack("approval", "batch with one over-limit invoice", A.agent, V("payBatchAsAgent", [[invB1, invB2], A.agent.address]));
  await attack("approval", "batch over-limit first", A.agent, V("payBatchAsAgent", [[invB2, invB1], A.agent.address]));
  const invQ = await mkInvoice(A.merchant, 5_000n, "appr-queue");
  await attack("approval", "request by stranger", A.stranger, V("requestAgentPayment", [invQ, A.agent.address]));
  await attack("approval", "request by owner (not agent)", A.owner, V("requestAgentPayment", [invQ, A.agent.address]));
  await attack("approval", "request nonexistent invoice", A.agent, V("requestAgentPayment", [keccak256(new TextEncoder().encode("ghost")), A.agent.address]));
  const reqRc = await genuine("agent requests approval", A.agent, V("requestAgentPayment", [invQ, A.agent.address]));
  const [reqEv] = parseEventLogs({ abi: v4Abi, logs: reqRc.logs, eventName: "AgentPaymentRequested" });
  const rid = reqEv.args.requestId;
  await attack("approval", "duplicate pending request", A.agent, V("requestAgentPayment", [invQ, A.agent.address]));
  await attack("approval", "approve by stranger", A.stranger, V("approveAgentPayment", [rid]));
  await attack("approval", "approve by guardian", A.guardian, V("approveAgentPayment", [rid]));
  await attack("approval", "approve by agent itself", A.agent, V("approveAgentPayment", [rid]));
  await attack("approval", "reject by stranger", A.stranger, V("rejectAgentPayment", [rid]));
  await attack("approval", "cancel by stranger", A.stranger, V("cancelAgentPaymentRequest", [rid]));
  await attack("approval", "approve nonexistent request", A.owner, V("approveAgentPayment", [999_999n]));
  await attack("approval", "reject nonexistent request", A.owner, V("rejectAgentPayment", [999_999n]));
  await genuine("owner approves", A.owner, V("approveAgentPayment", [rid]));
  await attack("approval", "double approve", A.owner, V("approveAgentPayment", [rid]));
  await attack("approval", "reject after approve", A.owner, V("rejectAgentPayment", [rid]));
  await attack("approval", "cancel after approve", A.agent, V("cancelAgentPaymentRequest", [rid]));
  await attack("approval", "request for paid invoice", A.agent, V("requestAgentPayment", [invQ, A.agent.address]));
  // approve after paid elsewhere
  const invQ2 = await mkInvoice(A.merchant, 5_000n, "appr-queue-2");
  const req2Rc = await genuine("agent requests 2", A.agent, V("requestAgentPayment", [invQ2, A.agent.address]));
  const [reqEv2] = parseEventLogs({ abi: v4Abi, logs: req2Rc.logs, eventName: "AgentPaymentRequested" });
  await genuine("human pays queued invoice", A.payer, V("pay", [invQ2, 5_000n]));
  await attack("approval", "approve after paid elsewhere", A.owner, V("approveAgentPayment", [reqEv2.args.requestId]));
  // approve after cancel of invoice
  const invQ3 = await mkInvoice(A.merchant, 5_000n, "appr-queue-3");
  const req3Rc = await genuine("agent requests 3", A.agent, V("requestAgentPayment", [invQ3, A.agent.address]));
  const [reqEv3] = parseEventLogs({ abi: v4Abi, logs: req3Rc.logs, eventName: "AgentPaymentRequested" });
  await genuine("merchant cancels queued invoice", A.merchant, V("cancelInvoice", [invQ3]));
  await attack("approval", "approve after invoice cancelled", A.owner, V("approveAgentPayment", [reqEv3.args.requestId]));
  // approve after allowlist removal
  await genuine("allowlist only on", A.owner, V("setAgentAllowlistOnly", [A.agent.address, true]));
  await genuine("allowlist merchant on", A.owner, V("setAgentPayee", [A.agent.address, A.merchant.address, true]));
  const invQ4 = await mkInvoice(A.merchant, 5_000n, "appr-queue-4");
  const req4Rc = await genuine("agent requests 4", A.agent, V("requestAgentPayment", [invQ4, A.agent.address]));
  const [reqEv4] = parseEventLogs({ abi: v4Abi, logs: req4Rc.logs, eventName: "AgentPaymentRequested" });
  await genuine("allowlist merchant off", A.owner, V("setAgentPayee", [A.agent.address, A.merchant.address, false]));
  await attack("approval", "approve after allowlist removed", A.owner, V("approveAgentPayment", [reqEv4.args.requestId]));
  await genuine("allowlist restore", A.owner, V("setAgentPayee", [A.agent.address, A.merchant.address, true]));
  await genuine("owner approves 4", A.owner, V("approveAgentPayment", [reqEv4.args.requestId]));
  await genuine("allowlist only off", A.owner, V("setAgentAllowlistOnly", [A.agent.address, false]));
  // approve after revoke
  const invQ5 = await mkInvoice(A.merchant, 5_000n, "appr-queue-5");
  const req5Rc = await genuine("agent requests 5", A.agent, V("requestAgentPayment", [invQ5, A.agent.address]));
  const [reqEv5] = parseEventLogs({ abi: v4Abi, logs: req5Rc.logs, eventName: "AgentPaymentRequested" });
  await genuine("revoke agent (queue)", A.owner, V("revokeAgent", [A.agent.address]));
  await attack("approval", "approve after revoke", A.owner, V("approveAgentPayment", [reqEv5.args.requestId]));
  await attack("approval", "request by revoked agent", A.agent, V("requestAgentPayment", [invQ5, A.agent.address]));
  await genuine("re-register agent 3", A.owner, V("registerAgent", ["atk-agent", A.agent.address, 50_000n, expiry]));
  await genuine("set auto limit again", A.owner, V("setAgentAutoApproveLimit", [A.agent.address, 2_000n]));
  // gasless agent payment above auto limit (valid owner signature)
  const invQG = await mkInvoice(A.merchant, 5_000n, "appr-gasless");
  const nonceQG = await read(V4, v4Abi, "authorizationNonce", [invQG]);
  const qgSig = split(await sign3009(A.owner, V4, 5_000n, nonceQG, vb));
  await attack("approval", "gasless agent pay above auto limit", A.partyD, V("payAsAgentWithAuthorization", [invQG, A.agent.address, A.owner.address, 0n, vb, qgSig.v, qgSig.r, qgSig.s]));
  // netting with over-limit agent entry
  const invN1 = await mkInvoice(A.merchant, 5_000n, "appr-net-1");
  const invN2 = await mkInvoice(A.payer, 1_000n, "appr-net-2");
  await attack("approval", "agent netting with over-limit entry", A.agent, V("settleNetAsAgent", [[invN1, invN2], [A.owner.address, A.merchant.address], A.agent.address, [], []], 3_000_000n));
  // approval extras
  const invBig = await mkInvoice(A.merchant, 60_000n, "appr-over-chain");
  await attack("approval", "request above chain limit", A.agent, V("requestAgentPayment", [invBig, A.agent.address]));
  const invQ6 = await mkInvoice(A.merchant, 5_000n, "appr-queue-6");
  const req6Rc = await genuine("agent requests 6", A.agent, V("requestAgentPayment", [invQ6, A.agent.address]));
  const [reqEv6] = parseEventLogs({ abi: v4Abi, logs: req6Rc.logs, eventName: "AgentPaymentRequested" });
  // Cancel is owner-or-agent by design (_closeApproval ownerOnly=false):
  // the owner cancelling is a fail-safe genuine control, not an attack.
  await genuine("owner cancels request (owner-or-agent cancel by design)", A.owner, V("cancelAgentPaymentRequest", [reqEv6.args.requestId]));
  await attack("approval", "approve owner-cancelled request", A.owner, V("approveAgentPayment", [reqEv6.args.requestId]));
  await attack("approval", "agent cancels already-cancelled request", A.agent, V("cancelAgentPaymentRequest", [reqEv6.args.requestId]));
  const invQ7 = await mkInvoice(A.merchant, 5_000n, "appr-queue-7");
  const req7Rc = await genuine("agent requests 7", A.agent, V("requestAgentPayment", [invQ7, A.agent.address]));
  const [reqEv7] = parseEventLogs({ abi: v4Abi, logs: req7Rc.logs, eventName: "AgentPaymentRequested" });
  await genuine("owner allowance to zero", A.owner, T("approve", [V4, 0n]));
  await attack("approval", "approve with zero owner allowance", A.owner, V("approveAgentPayment", [reqEv7.args.requestId]));
  await genuine("owner allowance restore", A.owner, T("approve", [V4, 2n ** 256n - 1n]));
  await genuine("agent cancels own request", A.agent, V("cancelAgentPaymentRequest", [reqEv7.args.requestId]));
  await attack("approval", "approve cancelled request", A.owner, V("approveAgentPayment", [reqEv7.args.requestId]));
  await attack("approval", "reject cancelled request", A.owner, V("rejectAgentPayment", [reqEv7.args.requestId]));
  for (const amt of [2_100n, 2_500n, 4_999n]) {
    const inv = await mkInvoice(A.merchant, amt, "appr-direct2");
    await attack("approval", `direct pay above auto limit (2) ${amt}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  // sub-agent approval by parent key must fail (only root owner approves); sub is still active from the delegation section
  await genuine("set sub auto limit", A.owner, V("setAgentAutoApproveLimit", [A.sub.address, 2_000n]));
  const invQS = await mkInvoice(A.merchant, 3_000n, "appr-sub");
  const reqSRc = await genuine("sub requests approval", A.sub, V("requestAgentPayment", [invQS, A.sub.address]));
  const [reqEvS] = parseEventLogs({ abi: v4Abi, logs: reqSRc.logs, eventName: "AgentPaymentRequested" });
  await attack("approval", "approve sub request by parent agent key", A.agent, V("approveAgentPayment", [reqEvS.args.requestId]));
  await genuine("owner approves sub request", A.owner, V("approveAgentPayment", [reqEvS.args.requestId]));

  // ============ Batch + netting attacks ============
  await attack("batch", "payBatch empty", A.payer, V("payBatch", [[]]));
  const invP1 = await mkInvoice(A.merchant, 1_000n, "batch-1");
  const invP2 = await mkInvoice(A.merchant, 1_000n, "batch-2");
  await attack("batch", "payBatch duplicate", A.payer, V("payBatch", [[invP1, invP1]]));
  await genuine("honest payBatch", A.payer, V("payBatch", [[invP1, invP2]]));
  await attack("batch", "payBatch with paid invoice", A.payer, V("payBatch", [[invP1]]));
  await attack("batch", "payBatchAsAgent impersonation", A.stranger, V("payBatchAsAgent", [[invP2], A.agent.address]));
  await attack("batch", "createInvoicesBatch 129", A.merchant, V("createInvoicesBatch", [Array(129).fill(100n), Array(129).fill("x"), 0n]), 8_000_000n);
  await attack("batch", "createInvoicesBatch zero amount", A.merchant, V("createInvoicesBatch", [[100n, 0n], ["a", "b"], 0n]));
  await attack("batch", "createInvoicesBatch length mismatch", A.merchant, V("createInvoicesBatch", [[100n, 100n], ["a"], 0n]));
  await attack("batch", "createInvoicesBatch empty", A.merchant, V("createInvoicesBatch", [[], [], 0n]));
  await attack("batch", "createInvoicesBatch past due", A.merchant, V("createInvoicesBatch", [[100n], ["x"], now() - 5n]));
  await attack("batch", "payBatch with nonexistent member", A.payer, V("payBatch", [[keccak256(new TextEncoder().encode("ghost6"))]]));
  const invBG1 = await mkInvoice(A.merchant, 30_000n, "batch-gross-1");
  const invBG2 = await mkInvoice(A.merchant, 30_000n, "batch-gross-2");
  await attack("batch", "payBatchAsAgent gross over limit", A.agent, V("payBatchAsAgent", [[invBG1, invBG2], A.agent.address]));
  // netting setup: A.merchant, A.payer, A.partyA cycle
  const mkNet = async () => {
    const a = await mkInvoice(A.merchant, 2_000n, "net-a");
    const b = await mkInvoice(A.payer, 2_000n, "net-b");
    const c = await mkInvoice(A.partyA, 2_000n, "net-c");
    return { ids: [a, b, c], payers: [A.payer.address, A.partyA.address, A.merchant.address] };
  };
  const net1 = await mkNet();
  await attack("netting", "settle 1-invoice set", A.keeper(), V("settleNet", [[net1.ids[0]], [A.payer.address], [], []], 2_000_000n));
  await attack("netting", "settle duplicate invoice", A.keeper(), V("settleNet", [[net1.ids[0], net1.ids[0]], [A.payer.address, A.payer.address], [], []], 2_000_000n));
  await attack("netting", "settle length mismatch", A.keeper(), V("settleNet", [net1.ids, [A.payer.address], [], []], 2_000_000n));
  await attack("netting", "settle zero payer", A.keeper(), V("settleNet", [net1.ids, [A.payer.address, A.partyA.address, "0x0000000000000000000000000000000000000000"], [], []], 2_000_000n));
  await genuine("honest zero-move settle", A.keeper(), V("settleNet", [net1.ids, net1.payers, [], []], 3_000_000n));
  await attack("netting", "replay settled set", A.keeper(), V("settleNet", [net1.ids, net1.payers, [], []], 2_000_000n));
  // asymmetric set with consents
  const net2a = await mkInvoice(A.merchant, 3_000n, "net2-a");
  const net2b = await mkInvoice(A.payer, 1_000n, "net2-b");
  const ids2 = [net2a, net2b];
  const payers2 = [A.payer.address, A.merchant.address];
  const setHash2 = await read(V4, v4Abi, "netSetHash", [ids2, payers2]);
  const exp2 = now() + 3600n;
  const goodConsent = [{ setHash: setHash2, maxDebit: 2_000n, expiry: exp2 }];
  const goodSig2 = [await signConsent(A.payer, setHash2, 2_000n, exp2)];
  await attack("netting", "forged consent (stranger signs)", A.keeper(), V("settleNet", [ids2, payers2, goodConsent, [await signConsent(A.stranger, setHash2, 2_000n, exp2)]], 3_000_000n));
  await attack("netting", "consent wrong setHash", A.keeper(), V("settleNet", [ids2, payers2, [{ setHash: keccak256(new TextEncoder().encode("other")), maxDebit: 2_000n, expiry: exp2 }], goodSig2], 3_000_000n));
  await attack("netting", "expired consent", A.keeper(), V("settleNet", [ids2, payers2, [{ setHash: setHash2, maxDebit: 2_000n, expiry: now() - 5n }], [await signConsent(A.payer, setHash2, 2_000n, now() - 5n)]], 3_000_000n));
  await attack("netting", "maxDebit below debit", A.keeper(), V("settleNet", [ids2, payers2, [{ setHash: setHash2, maxDebit: 1_999n, expiry: exp2 }], [await signConsent(A.payer, setHash2, 1_999n, exp2)]], 3_000_000n));
  await attack("netting", "malleable consent signature", A.keeper(), V("settleNet", [ids2, payers2, goodConsent, [await signConsent(A.payer, setHash2, 2_000n, exp2, true)]], 3_000_000n));
  await attack("netting", "consent count mismatch (missing)", A.keeper(), V("settleNet", [ids2, payers2, [], []], 3_000_000n));
  await attack("netting", "consent count mismatch (extra)", A.keeper(), V("settleNet", [ids2, payers2, [...goodConsent, ...goodConsent], [...goodSig2, ...goodSig2]], 3_000_000n));
  await attack("netting", "garbage consent signature", A.keeper(), V("settleNet", [ids2, payers2, goodConsent, [`0x${"ab".repeat(65)}`]], 3_000_000n));
  // zero-allowance atomicity: payer revokes allowance, settle must revert atomically
  await genuine("payer allowance to zero", A.payer, T("approve", [V4, 0n]));
  await attack("netting", "settle with zero allowance (atomic)", A.keeper(), V("settleNet", [ids2, payers2, goodConsent, goodSig2], 3_000_000n));
  check(!(await read(V4, v4Abi, "isPaid", [net2a])), "atomicity: invoice still open after failed settle");
  await genuine("payer allowance restore", A.payer, T("approve", [V4, 2n ** 256n - 1n]));
  await genuine("honest asymmetric settle", A.keeper(), V("settleNet", [ids2, payers2, goodConsent, goodSig2], 3_000_000n));
  // cancelled member
  const net3 = await mkNet();
  await genuine("cancel net member", A.merchant, V("cancelInvoice", [net3.ids[0]]));
  await attack("netting", "settle with cancelled member", A.keeper(), V("settleNet", [net3.ids, net3.payers, [], []], 3_000_000n));
  // agent netting gross evasion: cycle where agent gross > limit but net 0
  await genuine("set auto limit 0 for netting test", A.owner, V("setAgentAutoApproveLimit", [A.agent.address, 0n]));
  const invE1 = await mkInvoice(A.merchant, 60_000n, "evade-1");
  const invE2 = await mkInvoice(A.owner, 60_000n, "evade-2");
  await attack("netting", "agent netting gross-limit evasion (cycle)", A.agent, V("settleNetAsAgent", [[invE1, invE2], [A.owner.address, A.merchant.address], A.agent.address, [], []], 3_000_000n));
  await attack("netting", "settleNetAsAgent impersonation", A.stranger, V("settleNetAsAgent", [[invE1, invE2], [A.owner.address, A.merchant.address], A.agent.address, [], []], 3_000_000n));
  // 129-invoice set
  const many = [];
  for (let i = 0; i < 129; i++) many.push(await mkInvoice(A.merchant, 100n, `many-${i}`));
  await attack("netting", "settle 129-invoice set", A.keeper(), V("settleNet", [many, many.map(() => A.payer.address), [], []], 20_000_000n));
  // netting extras
  const net4 = await mkNet();
  await genuine("pay one net4 member", A.payer, V("pay", [net4.ids[0], 2_000n]));
  await attack("netting", "settle with paid member", A.keeper(), V("settleNet", [net4.ids, net4.payers, [], []], 3_000_000n));
  const net5a = await mkInvoice(A.merchant, 3_000n, "net5-a");
  const net5b = await mkInvoice(A.payer, 1_000n, "net5-b");
  const ids5 = [net5a, net5b];
  const payers5 = [A.payer.address, A.merchant.address];
  const setHash5 = await read(V4, v4Abi, "netSetHash", [ids5, payers5]);
  await attack("netting", "consent signed by creditor not debtor", A.keeper(), V("settleNet", [ids5, payers5, [{ setHash: setHash5, maxDebit: 2_000n, expiry: exp2 }], [await signConsent(A.merchant, setHash5, 2_000n, exp2)]], 3_000_000n));
  await attack("netting", "settleNetAsAgent by owner not agent key", A.owner, V("settleNetAsAgent", [ids5, payers5, A.agent.address, [], []], 3_000_000n));
  const net6a = await mkInvoice(A.merchant, 1_000n, "net6-exp", now() + 25n);
  const net6b = await mkInvoice(A.payer, 1_000n, "net6-b");
  await sleep(30_000);
  await attack("netting", "settle with expired member", A.keeper(), V("settleNet", [[net6a, net6b], [A.payer.address, A.merchant.address], [], []], 3_000_000n));

  // ============ Subscriptions attacks ============
  const planRc = await genuine("create plan atk", A.merchant, S("createPlan", [3_000n, 60n, "atk plan"]));
  const [planEv] = parseEventLogs({ abi: subsAbi, logs: planRc.logs, eventName: "PlanCreated" });
  const planId = planEv.args.planId;
  await attack("subs", "createPlan zero amount", A.merchant, S("createPlan", [0n, 60n, "x"]));
  await attack("subs", "createPlan interval 59", A.merchant, S("createPlan", [1_000n, 59n, "x"]));
  await attack("subs", "createPlan interval 0", A.merchant, S("createPlan", [1_000n, 0n, "x"]));
  await attack("subs", "subscribe nonexistent plan", A.payer, S("subscribe", [999_999n, 0]));
  await attack("subs", "subscribe without allowance", A.stranger, S("subscribe", [planId, 0]));
  await attack("subs", "deactivate plan by stranger", A.stranger, S("deactivatePlan", [planId]));
  await attack("subs", "deactivate nonexistent plan", A.merchant, S("deactivatePlan", [999_999n]));
  const subRc = await genuine("subscribe atk", A.payer, S("subscribe", [planId, 2]));
  const [subEv] = parseEventLogs({ abi: subsAbi, logs: subRc.logs, eventName: "Subscribed" });
  const subId = subEv.args.subId;
  await genuine("collect period 1", A.keeper(), S("collectSubscription", [subId]));
  await attack("subs", "double collect same period", A.keeper(), S("collectSubscription", [subId]));
  await attack("subs", "collect nonexistent sub", A.keeper(), S("collectSubscription", [999_999n]));
  await attack("subs", "cancel by stranger", A.stranger, S("cancelSubscription", [subId]));
  await attack("subs", "cancel nonexistent sub", A.payer, S("cancelSubscription", [999_999n]));
  await sleep(62_000);
  await genuine("collect period 2 (completes)", A.keeper(), S("collectSubscription", [subId]));
  await attack("subs", "collect after complete", A.keeper(), S("collectSubscription", [subId]));
  await attack("subs", "cancel completed sub", A.payer, S("cancelSubscription", [subId]));
  // cancel path
  const sub2Rc = await genuine("subscribe atk 2", A.payer, S("subscribe", [planId, 0]));
  const [subEv2] = parseEventLogs({ abi: subsAbi, logs: sub2Rc.logs, eventName: "Subscribed" });
  await genuine("cancel sub 2", A.payer, S("cancelSubscription", [subEv2.args.subId]));
  await attack("subs", "collect cancelled sub", A.keeper(), S("collectSubscription", [subEv2.args.subId]));
  await attack("subs", "cancel twice", A.payer, S("cancelSubscription", [subEv2.args.subId]));
  // deactivate path
  const sub3Rc = await genuine("subscribe atk 3", A.payer, S("subscribe", [planId, 0]));
  const [subEv3] = parseEventLogs({ abi: subsAbi, logs: sub3Rc.logs, eventName: "Subscribed" });
  await genuine("deactivate plan", A.merchant, S("deactivatePlan", [planId]));
  await attack("subs", "collect deactivated plan", A.keeper(), S("collectSubscription", [subEv3.args.subId]));
  await attack("subs", "subscribe deactivated plan", A.payer, S("subscribe", [planId, 0]));
  // allowance revoked
  const plan2Rc = await genuine("create plan atk 2", A.merchant, S("createPlan", [2_000n, 60n, "atk plan 2"]));
  const [planEv2] = parseEventLogs({ abi: subsAbi, logs: plan2Rc.logs, eventName: "PlanCreated" });
  await genuine("partyB approve exact", A.partyB, T("approve", [V4, 2_000n]));
  const sub4Rc = await genuine("subscribe atk 4", A.partyB, S("subscribe", [planEv2.args.planId, 0]));
  const [subEv4] = parseEventLogs({ abi: subsAbi, logs: sub4Rc.logs, eventName: "Subscribed" });
  await genuine("collect atk4 p1", A.keeper(), S("collectSubscription", [subEv4.args.subId]));
  await sleep(62_000);
  await attack("subs", "collect after allowance exhausted", A.keeper(), S("collectSubscription", [subEv4.args.subId]));
  // agent subs
  await genuine("set auto limit 2000 (subs)", A.owner, V("setAgentAutoApproveLimit", [A.agent.address, 2_000n]));
  const plan3Rc = await genuine("create plan atk 3", A.merchant, S("createPlan", [3_000n, 60n, "atk plan 3"]));
  const [planEv3] = parseEventLogs({ abi: subsAbi, logs: plan3Rc.logs, eventName: "PlanCreated" });
  await attack("subs", "subscribeAsAgent impersonation", A.stranger, S("subscribeAsAgent", [planEv3.args.planId, A.agent.address, 0]));
  const sub5Rc = await genuine("agent subscribes", A.agent, S("subscribeAsAgent", [planEv3.args.planId, A.agent.address, 0]));
  const [subEv5] = parseEventLogs({ abi: subsAbi, logs: sub5Rc.logs, eventName: "Subscribed" });
  await attack("subs", "agent collect above auto limit", A.keeper(), S("collectSubscription", [subEv5.args.subId]));
  await genuine("raise auto limit", A.owner, V("setAgentAutoApproveLimit", [A.agent.address, 5_000n]));
  await genuine("agent collect ok", A.keeper(), S("collectSubscription", [subEv5.args.subId]));
  await genuine("revoke agent (subs)", A.owner, V("revokeAgent", [A.agent.address]));
  await sleep(62_000);
  await attack("subs", "agent collect after revoke", A.keeper(), S("collectSubscription", [subEv5.args.subId]));
  await attack("subs", "subscribeAsAgent revoked", A.agent, S("subscribeAsAgent", [planEv3.args.planId, A.agent.address, 0]));
  await genuine("re-register agent 4", A.owner, V("registerAgent", ["atk-agent", A.agent.address, 50_000n, expiry]));
  // subs extras
  const plan4Rc = await genuine("create plan atk 4 (big)", A.merchant, S("createPlan", [60_000n, 60n, "atk plan 4"]));
  const [planEv4] = parseEventLogs({ abi: subsAbi, logs: plan4Rc.logs, eventName: "PlanCreated" });
  // Subscribe moves no money and does not check the spend limit; the
  // limit is enforced atomically at collect time. Prove both halves.
  const subBigRc = await genuine("agent subscribes above-limit plan (no money moves)", A.agent, S("subscribeAsAgent", [planEv4.args.planId, A.agent.address, 0]));
  const [subBigEv] = parseEventLogs({ abi: subsAbi, logs: subBigRc.logs, eventName: "Subscribed" });
  await attack("subs", "collect above-limit agent sub", A.keeper(), S("collectSubscription", [subBigEv.args.subId]));
  await genuine("partyC approve big", A.partyC, T("approve", [V4, 60_000n]));
  const sub6Rc = await genuine("partyC subscribes big plan", A.partyC, S("subscribe", [planEv4.args.planId, 0]));
  const [subEv6] = parseEventLogs({ abi: subsAbi, logs: sub6Rc.logs, eventName: "Subscribed" });
  await attack("subs", "collect with insufficient balance", A.keeper(), S("collectSubscription", [subEv6.args.subId]));
  await attack("subs", "subscribeAsAgent nonexistent plan", A.agent, S("subscribeAsAgent", [999_999n, A.agent.address, 0]));

  // ============ Attestation / identity / wiring attacks ============
  const invAtt = await mkInvoice(A.merchant, 1_000n, "attest-1");
  const hash1 = keccak256(new TextEncoder().encode("pq-sig-1"));
  await genuine("anchor attestation", A.merchant, V("anchorAttestation", [invAtt, hash1]));
  await attack("attest", "double anchor", A.merchant, V("anchorAttestation", [invAtt, hash1]));
  const invAtt2 = await mkInvoice(A.merchant, 1_000n, "attest-2");
  await attack("attest", "anchor by stranger", A.stranger, V("anchorAttestation", [invAtt2, hash1]));
  await attack("attest", "anchor zero hash", A.merchant, V("anchorAttestation", [invAtt2, `0x${"00".repeat(32)}`]));
  await attack("attest", "anchor nonexistent invoice", A.merchant, V("anchorAttestation", [keccak256(new TextEncoder().encode("ghost2")), hash1]));
  await attack("identity", "set identity by stranger", A.stranger, V("setAgentIdentity", [A.agent.address, A.stranger.address, 1n]));
  await attack("identity", "set identity for ghost agent", A.owner, V("setAgentIdentity", [A.stranger.address, A.stranger.address, 1n]));
  await attack("wiring", "setSubscriptionsContract again", A.owner, V("setSubscriptionsContract", [A.stranger.address]));
  await attack("wiring", "createInvoiceFor by stranger", A.stranger, V("createInvoiceFor", [A.merchant.address, 1_000n, "forged"]));
  await attack("wiring", "collectInvoicePayment by stranger", A.stranger, V("collectInvoicePayment", [invAtt, A.payer.address]));
  await attack("wiring", "collectInvoicePaymentAsAgent by stranger", A.stranger, V("collectInvoicePaymentAsAgent", [invAtt, A.agent.address]));
  await attack("wiring", "collectInvoicePayment by merchant", A.merchant, V("collectInvoicePayment", [invAtt, A.payer.address]));

  // ============ More genuine controls (breadth) ============
  for (let i = 0; i < 6; i++) {
    const inv = await mkInvoice(A.merchant, 1_000n + BigInt(i), `ctrl-pay-${i}`);
    await genuine(`control pay ${i}`, A.payer, V("pay", [inv, 1_000n + BigInt(i)]));
  }
  for (let i = 0; i < 4; i++) {
    const inv = await mkInvoice(A.merchant, 1_500n, `ctrl-agent-${i}`);
    await genuine(`control agent pay ${i}`, A.agent, V("payAsAgent", [inv, A.agent.address]));
  }
  const batchIds = [];
  for (let i = 0; i < 4; i++) batchIds.push(await mkInvoice(A.merchant2, 800n, `ctrl-batch-${i}`));
  await genuine("control payBatch", A.payer, V("payBatch", [batchIds]));
  const netC = await mkNet();
  await genuine("control settle cycle", A.keeper(), V("settleNet", [netC.ids, netC.payers, [], []], 3_000_000n));

  const contractBal = await read(TUSD8, erc20, "balanceOf", [V4]);
  check(contractBal === 0n, "V4 balance 0 after campaign");
  results.totals = {
    attacks: results.attacks.length,
    attacksRefused: results.attacks.filter((a) => a.refused).length,
    genuine: results.genuine.length,
    contractBalance: "0",
  };
  results.finishedAt = new Date().toISOString();
  save();
  console.log(`CAMPAIGN DONE: ${results.totals.attacksRefused}/${results.totals.attacks} attacks refused, ${results.totals.genuine} genuine txs succeeded`);
}

function check(cond, msg) { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); }
A.keeper = () => A.partyD;

main().catch((e) => { console.error("CAMPAIGN FAILED:", e.shortMessage || e.message); console.error("name:", e.name, "| details:", e.details, "| cause:", e.cause?.name, e.cause?.shortMessage, e.cause?.details); console.error((e.stack || "").split("\n").slice(0, 8).join("\n")); save(); process.exit(1); });
