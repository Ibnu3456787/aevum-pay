#!/usr/bin/env node
/**
 * AevumPayV3 delegation + guardian live demo (4 Dec 2026, chain 44005).
 * Flow: owner registers agent (limit 0.03 tUSD8) → agent delegates sub-agent
 * (limit 0.02) → merchant invoice 0.005 → sub pays (chain debits verified
 * on-chain) → owner appoints guardian → guardian kill-switch revokes parent
 * → sub payment simulation reverts AgentIsRevoked (recorded as proof) and
 * isAgentActive(sub) reads false. Receipts → ../tools/v3-demo-results.json.
 * Every broadcast is simulated first. Testnet only; keys throwaway in
 * ~/workspace/qday-aevum/keys/v3-demo.json (mode 600, never printed).
 *
 *   AEVUMPAY_V3=0x… node v3-delegation-demo.mjs
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseEventLogs, encodeFunctionData, keccak256 } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const V3 = process.env.AEVUMPAY_V3;
if (!V3) throw new Error("set AEVUMPAY_V3");
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);
const funder = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);
const keysPath = `${HOME}/workspace/qday-aevum/keys/v3-demo.json`;
let keys;
if (existsSync(keysPath)) keys = JSON.parse(readFileSync(keysPath, "utf8"));
else {
  keys = { owner: generatePrivateKey(), agent: generatePrivateKey(), sub: generatePrivateKey(), guardian: generatePrivateKey(), merchant: generatePrivateKey() };
  writeFileSync(keysPath, JSON.stringify(keys, null, 2), { mode: 0o600 });
}
const owner = privateKeyToAccount(keys.owner);
const agent = privateKeyToAccount(keys.agent);
const sub = privateKeyToAccount(keys.sub);
const guardian = privateKeyToAccount(keys.guardian);
const merchant = privateKeyToAccount(keys.merchant);

const abi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt) returns (bytes32)",
  "function registerAgent(string name, address agentAddress, uint256 spendLimit, uint64 expiry)",
  "function registerSubAgent(address parentAgent, string name, address subAddress, uint256 spendLimit, uint64 expiry)",
  "function setAgentGuardian(address agentAddress, address guardian)",
  "function revokeAgent(address agentAddress)",
  "function payAsAgent(bytes32 invoiceId, address agentAddress)",
  "function spentOf(address agentAddress) view returns (uint256)",
  "function chainRemaining(address agentAddress) view returns (uint256)",
  "function isAgentActive(address agentAddress) view returns (bool)",
  "function parentOf(address agentAddress) view returns (address)",
  "function depthOf(address agentAddress) view returns (uint8)",
  "function isPaid(bytes32 invoiceId) view returns (bool)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
  "event SubAgentRegistered(address indexed parent, address indexed sub, string name, uint256 spendLimit, uint64 expiry)",
  "event GuardianKillSwitch(address indexed agent, address indexed guardian)",
  "event AgentPayment(bytes32 indexed invoiceId, address indexed agent, address indexed owner, uint256 amount)",
]);
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const out = { contract: V3, chainId: 44005, steps: [] };
const record = (step, data) => { out.steps.push({ step, ...data }); console.log(step, JSON.stringify(data)); };

async function send(account, call, gasFloor = 600_000n) {
  const data = encodeFunctionData(call);
  const est = await pub.estimateGas({ to: call.address, data, account: account.address });
  const gas = est * 2n > gasFloor ? est * 2n : gasFloor;
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
  const raw = await account.signTransaction({ to: call.address, data, gas, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  await pub.sendRawTransaction({ serializedTransaction: raw });
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, block: rc.blockNumber, logs: rc.logs };
}
const read = (fn, args) => pub.readContract({ address: V3, abi, functionName: fn, args });
const bal = (a) => pub.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a] });

async function main() {
  // Fund demo accounts from the buyer key (tiny amounts; gas is near-free on this chain).
  for (const a of [owner, agent, sub, guardian, merchant]) {
    const g = await pub.getBalance({ address: a.address });
    if (g < 500_000_000_000_000n) {
      const nonce = await pub.getTransactionCount({ address: funder.address, blockTag: "pending" });
      const raw = await funder.signTransaction({ to: a.address, value: 1_000_000_000_000_000n, gas: 21000n, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
      await pub.sendRawTransaction({ serializedTransaction: raw });
      await pub.waitForTransactionReceipt({ hash: keccak256(raw), timeout: 120000 });
    }
  }
  if ((await bal(owner.address)) < 100_000n) {
    await send(deployer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [owner.address, 100_000n] });
  }
  record("funded", { owner: owner.address, agent: agent.address, sub: sub.address, guardian: guardian.address, merchant: merchant.address });

  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  let r = await send(owner, { address: V3, abi, functionName: "registerAgent", args: ["v3-demo-agent", agent.address, 30_000n, expiry] });
  record("registerAgent", { tx: r.hash, block: r.block.toString(), limit: "30000" });
  await send(owner, { address: TUSD8, abi: erc20, functionName: "approve", args: [V3, 2n ** 256n - 1n] });

  r = await send(agent, { address: V3, abi, functionName: "registerSubAgent", args: [agent.address, "v3-demo-sub", sub.address, 20_000n, expiry] });
  const [subEv] = parseEventLogs({ abi, logs: r.logs, eventName: "SubAgentRegistered" });
  record("registerSubAgent(by parent agent)", { tx: r.hash, block: r.block.toString(), parent: subEv.args.parent, sub: subEv.args.sub, limit: "20000", depth: await read("depthOf", [sub.address]).then(String) });

  r = await send(merchant, { address: V3, abi, functionName: "createInvoice", args: [5_000n, "v3 delegation demo", 0n] });
  const [invEv] = parseEventLogs({ abi, logs: r.logs, eventName: "InvoiceCreated" });
  const invoiceId = invEv.args.invoiceId;
  record("createInvoice", { tx: r.hash, invoiceId, amount: "5000" });

  const merchantBefore = await bal(merchant.address);
  r = await send(sub, { address: V3, abi, functionName: "payAsAgent", args: [invoiceId, sub.address] });
  const [payEv] = parseEventLogs({ abi, logs: r.logs, eventName: "AgentPayment" });
  record("sub pays invoice", {
    tx: r.hash, block: r.block.toString(), paid: await read("isPaid", [invoiceId]),
    merchantDelta: ((await bal(merchant.address)) - merchantBefore).toString(),
    subSpent: (await read("spentOf", [sub.address])).toString(),
    parentSpent: (await read("spentOf", [agent.address])).toString(),
    chainRemainingSub: (await read("chainRemaining", [sub.address])).toString(),
    agentPaymentEvent: { agent: payEv.args.agent, owner: payEv.args.owner, amount: payEv.args.amount.toString() },
  });

  r = await send(owner, { address: V3, abi, functionName: "setAgentGuardian", args: [agent.address, guardian.address] });
  record("setAgentGuardian", { tx: r.hash, guardian: guardian.address });

  r = await send(guardian, { address: V3, abi, functionName: "revokeAgent", args: [agent.address] });
  const [killEv] = parseEventLogs({ abi, logs: r.logs, eventName: "GuardianKillSwitch" });
  record("guardian kill-switch", { tx: r.hash, block: r.block.toString(), killed: killEv.args.agent, by: killEv.args.guardian });

  // Proof the subtree is dead: a fresh invoice + sub payment simulation reverts.
  r = await send(merchant, { address: V3, abi, functionName: "createInvoice", args: [5_000n, "post-kill attempt", 0n] });
  const [inv2] = parseEventLogs({ abi, logs: r.logs, eventName: "InvoiceCreated" });
  let revertProof;
  try {
    await pub.call({ account: sub.address, to: V3, data: encodeFunctionData({ abi, functionName: "payAsAgent", args: [inv2.args.invoiceId, sub.address] }) });
    revertProof = "NO REVERT — BUG";
  } catch (e) {
    revertProof = (e.shortMessage || e.message || "").slice(0, 200);
  }
  record("sub payment after kill (simulation)", {
    invoiceId: inv2.args.invoiceId, reverts: revertProof,
    isAgentActiveSub: await read("isAgentActive", [sub.address]),
    isAgentActiveParent: await read("isAgentActive", [agent.address]),
    invoiceStillOpen: !(await read("isPaid", [inv2.args.invoiceId])),
  });
  if (revertProof === "NO REVERT — BUG") throw new Error("kill-switch failed to block sub payment");

  out.finishedAt = new Date().toISOString();
  writeFileSync(new URL("../tools/v3-demo-results.json", import.meta.url), JSON.stringify(out, null, 2));
  console.log("DEMO DONE — receipts in tools/v3-demo-results.json");
}

main().catch((e) => { console.error("DEMO FAILED:", e.shortMessage || e.message); process.exit(1); });
