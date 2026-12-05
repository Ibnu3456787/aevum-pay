#!/usr/bin/env node
/**
 * AevumPayV4 live evidence run (5 Dec 2026): honest flows for the v4 additions
 * on chain 44005 — CoP skeleton + timelocked name change, human approval queue,
 * subscriptions (human + agent-funded), ERC-8004 identity binding, gasless pay,
 * and a zero-move netting cycle. Every tx is simulated before broadcast and
 * verified from receipts/events/state. Record -> ../tools/v4-testnet-results.json
 *
 * Testnet only. Actor keys are throwaways in ~/workspace/qday-aevum/keys/
 * (v3-demo + sdk-examples sets, disjoint from the epoch-run actors).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseEventLogs, encodeFunctionData, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const deploy = JSON.parse(readFileSync(new URL("../tools/v4-deploy.json", import.meta.url), "utf8"));
const V4 = deploy.aevumPayV4.address;
const SUBS = deploy.aevumSubscriptions.address;
const IDENTITY_REGISTRY = "0x0F384d4AedD450614F258D209EFD81138a6F983f";
const AGENT_URI = "https://raw.githubusercontent.com/Ibnu3456787/aevum-pay/main/examples/agent-registration.json";
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

const v4Artifact = JSON.parse(readFileSync(new URL("../contracts/out/AevumPayV4.sol/AevumPayV4.json", import.meta.url), "utf8"));
const subsArtifact = JSON.parse(readFileSync(new URL("../contracts/out/AevumSubscriptions.sol/AevumSubscriptions.json", import.meta.url), "utf8"));
const v4Abi = v4Artifact.abi;
const subsAbi = subsArtifact.abi;
const erc20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);
const identityAbi = parseAbi([
  "function register(string agentURI) returns (uint256)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

const demo = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v3-demo.json`, "utf8"));
const sdk = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/sdk-examples.json`, "utf8"));
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/v4-funder.json`, "utf8")).private_key);
const A = {
  owner: privateKeyToAccount(demo.owner),
  agent: privateKeyToAccount(demo.agent),
  sub: privateKeyToAccount(demo.sub),
  guardian: privateKeyToAccount(demo.guardian),
  merchant: privateKeyToAccount(demo.merchant),
  merchant2: privateKeyToAccount(sdk.merchant),
  subscriber: privateKeyToAccount(sdk.customer),
  keeper: privateKeyToAccount(sdk.partyD),
};

const results = { contract: V4, subscriptions: SUBS, chainId: 44005, flows: [], startedAt: new Date().toISOString() };
const save = () => writeFileSync(new URL("../tools/v4-testnet-results.json", import.meta.url), JSON.stringify(results, null, 2));
function record(flow, data) { results.flows.push({ flow, ...data }); save(); console.log(`✓ ${flow}: ${JSON.stringify(data).slice(0, 220)}`); }
function check(cond, msg) { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); }

async function send(account, call, gasFloor = 400_000n) {
  const data = encodeFunctionData(call);
  await pub.simulateContract({ ...call, account: account.address });
  const est = await pub.estimateGas({ to: call.address, data, account: account.address });
  const gas = est * 2n > gasFloor ? est * 2n : gasFloor;
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
  const raw = await account.signTransaction({ to: call.address, data, gas, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  await pub.sendRawTransaction({ serializedTransaction: raw });
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 240000 });
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber, logs: rc.logs };
}
const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fund(account, tusd8Target, gasTarget = 1_200_000_000_000_000n) {
  const gas = await pub.getBalance({ address: account.address });
  if (gas < gasTarget) {
    const nonce = await pub.getTransactionCount({ address: buyer.address, blockTag: "pending" });
    const raw = await buyer.signTransaction({ to: account.address, value: gasTarget - gas, gas: 60_000n, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
    await pub.sendRawTransaction({ serializedTransaction: raw });
    await pub.waitForTransactionReceipt({ hash: keccak256(raw) });
  }
  const bal = await read(TUSD8, erc20, "balanceOf", [account.address]);
  if (bal < tusd8Target) await send(buyer, { address: TUSD8, abi: erc20, functionName: "transfer", args: [account.address, tusd8Target - bal] });
}

async function main() {
  console.log(`V4 ${V4} subs ${SUBS}`);
  for (const a of Object.values(A)) await fund(a, 30_000n);
  await fund(A.owner, 80_000n);
  await send(A.owner, { address: TUSD8, abi: erc20, functionName: "approve", args: [V4, 2n ** 256n - 1n] });
  await send(A.subscriber, { address: TUSD8, abi: erc20, functionName: "approve", args: [V4, 2n ** 256n - 1n] });
  await send(A.merchant, { address: TUSD8, abi: erc20, functionName: "approve", args: [V4, 2n ** 256n - 1n] });

  // ---- CoP: skeleton + timelocked name change ----
  const reg = await send(A.merchant, { address: V4, abi: v4Abi, functionName: "registerName", args: ["modtdoctor"] });
  const skelOwner = await read(V4, v4Abi, "merchantOfSkeleton", ["m0dtd0ct0r"]);
  check(skelOwner.toLowerCase() === A.merchant.address.toLowerCase(), "lookalike skeleton resolves to merchant");
  const change = await send(A.merchant, { address: V4, abi: v4Abi, functionName: "registerName", args: ["modtdoctor-pay"] });
  const [pendingName, executeAfter] = await read(V4, v4Abi, "pendingNameChangeOf", [A.merchant.address]);
  const liveName = await read(V4, v4Abi, "nameOf", [A.merchant.address]);
  check(pendingName === "modtdoctor-pay" && liveName === "modtdoctor", "name change pending, old name still live");
  record("cop-skeleton-and-timelock", { registerTx: reg.hash, changeTx: change.hash, pendingName, executeAfter: Number(executeAfter), liveName, block: Number(change.block) });

  // ---- Approval queue ----
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
  const regAgent = await send(A.owner, { address: V4, abi: v4Abi, functionName: "registerAgent", args: ["v4-helper", A.agent.address, 50_000n, expiry] });
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "setAgentAutoApproveLimit", args: [A.agent.address, 2_000n] });
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "setAgentGuardian", args: [A.agent.address, A.guardian.address] });

  const mkInvoice = async (amount, memo) => {
    const r = await send(A.merchant, { address: V4, abi: v4Abi, functionName: "createInvoice", args: [amount, memo, 0n] });
    const [ev] = parseEventLogs({ abi: v4Abi, logs: r.logs, eventName: "InvoiceCreated" });
    return ev.args.invoiceId;
  };

  const small = await mkInvoice(1_000n, "v4 small auto");
  const autoPay = await send(A.agent, { address: V4, abi: v4Abi, functionName: "payAsAgent", args: [small, A.agent.address] });
  check(await read(V4, v4Abi, "isPaid", [small]), "small invoice auto-paid");
  record("approval-auto-under-limit", { invoiceId: small, tx: autoPay.hash, block: Number(autoPay.block) });

  const big = await mkInvoice(5_000n, "v4 big queued");
  const req = await send(A.agent, { address: V4, abi: v4Abi, functionName: "requestAgentPayment", args: [big, A.agent.address] });
  const [reqEv] = parseEventLogs({ abi: v4Abi, logs: req.logs, eventName: "AgentPaymentRequested" });
  const requestId = reqEv.args.requestId;
  const approve = await send(A.owner, { address: V4, abi: v4Abi, functionName: "approveAgentPayment", args: [requestId] });
  check(await read(V4, v4Abi, "isPaid", [big]), "approved invoice paid");
  check((await read(V4, v4Abi, "spentOf", [A.agent.address])) === 6_000n, "agent spent 6000 gross");
  record("approval-queue-approve", { invoiceId: big, requestId: Number(requestId), requestTx: req.hash, approveTx: approve.hash, block: Number(approve.block) });

  const big2 = await mkInvoice(4_000n, "v4 big rejected");
  const req2 = await send(A.agent, { address: V4, abi: v4Abi, functionName: "requestAgentPayment", args: [big2, A.agent.address] });
  const [reqEv2] = parseEventLogs({ abi: v4Abi, logs: req2.logs, eventName: "AgentPaymentRequested" });
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "rejectAgentPayment", args: [reqEv2.args.requestId] });
  check(!(await read(V4, v4Abi, "isPaid", [big2])), "rejected invoice stays open");
  const humanPay = await send(A.subscriber, { address: V4, abi: v4Abi, functionName: "pay", args: [big2, 4_000n] });
  check(await read(V4, v4Abi, "isPaid", [big2]), "human pays rejected invoice");
  record("approval-queue-reject-then-human-pay", { invoiceId: big2, requestId: Number(reqEv2.args.requestId), humanPayTx: humanPay.hash });

  // Sub-agent request approved by root owner.
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "registerSubAgent", args: [A.agent.address, "v4-sub", A.sub.address, 20_000n, expiry] });
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "setAgentAutoApproveLimit", args: [A.sub.address, 2_000n] });
  const subInv = await mkInvoice(3_000n, "v4 sub queued");
  const subReq = await send(A.sub, { address: V4, abi: v4Abi, functionName: "requestAgentPayment", args: [subInv, A.sub.address] });
  const [subEv] = parseEventLogs({ abi: v4Abi, logs: subReq.logs, eventName: "AgentPaymentRequested" });
  await send(A.owner, { address: V4, abi: v4Abi, functionName: "approveAgentPayment", args: [subEv.args.requestId] });
  check((await read(V4, v4Abi, "spentOf", [A.sub.address])) === 3_000n, "sub spent 3000");
  check((await read(V4, v4Abi, "spentOf", [A.agent.address])) === 9_000n, "parent chain-debited to 9000");
  record("approval-subagent-chain-debit", { invoiceId: subInv, requestId: Number(subEv.args.requestId) });

  // ---- ERC-8004 identity ----
  const idReg = await send(A.owner, { address: IDENTITY_REGISTRY, abi: identityAbi, functionName: "register", args: [AGENT_URI] });
  const [regEv] = parseEventLogs({ abi: identityAbi, logs: idReg.logs, eventName: "Registered" });
  const identityId = regEv.args.agentId;
  const bind = await send(A.owner, { address: V4, abi: v4Abi, functionName: "setAgentIdentity", args: [A.agent.address, IDENTITY_REGISTRY, identityId] });
  const [regAddr, boundId] = await read(V4, v4Abi, "agentIdentityOf", [A.agent.address]);
  check(regAddr.toLowerCase() === IDENTITY_REGISTRY.toLowerCase() && boundId === identityId, "identity binding readback");
  const uri = await read(IDENTITY_REGISTRY, identityAbi, "tokenURI", [identityId]);
  record("erc8004-identity-binding", { identityRegistry: IDENTITY_REGISTRY, identityId: Number(identityId), registerTx: idReg.hash, bindTx: bind.hash, tokenURI: uri });

  // ---- Subscriptions: human ----
  const planTx = await send(A.merchant, { address: SUBS, abi: subsAbi, functionName: "createPlan", args: [3_000n, 60n, "v4 hosting plan"] });
  const [planEv] = parseEventLogs({ abi: subsAbi, logs: planTx.logs, eventName: "PlanCreated" });
  const planId = planEv.args.planId;
  const subTx = await send(A.subscriber, { address: SUBS, abi: subsAbi, functionName: "subscribe", args: [planId, 3] });
  const [subEv2] = parseEventLogs({ abi: subsAbi, logs: subTx.logs, eventName: "Subscribed" });
  const subId = subEv2.args.subId;
  const collects = [];
  for (let period = 1; period <= 3; period++) {
    if (period > 1) await sleep(62_000);
    const c = await send(A.keeper, { address: SUBS, abi: subsAbi, functionName: "collectSubscription", args: [subId] });
    const [colEv] = parseEventLogs({ abi: subsAbi, logs: c.logs, eventName: "SubscriptionCollected" });
    check(await read(V4, v4Abi, "isPaid", [colEv.args.invoiceId]), `period ${period} invoice paid`);
    collects.push({ period, invoiceId: colEv.args.invoiceId, tx: c.hash, block: Number(c.block) });
  }
  const subState = await read(SUBS, subsAbi, "subscriptionOf", [subId]);
  check(subState.periodsPaid === 3 && subState.active === false, "subscription completed after 3 periods");
  record("subscription-human-3-periods", { planId: Number(planId), subId: Number(subId), collects });

  // Refund period 2.
  const refund = await send(A.merchant, { address: V4, abi: v4Abi, functionName: "refund", args: [collects[1].invoiceId] });
  record("subscription-period-refund", { invoiceId: collects[1].invoiceId, tx: refund.hash });

  // ---- Subscriptions: agent-funded ----
  const aPlanTx = await send(A.merchant, { address: SUBS, abi: subsAbi, functionName: "createPlan", args: [1_000n, 60n, "v4 agent plan"] });
  const [aPlanEv] = parseEventLogs({ abi: subsAbi, logs: aPlanTx.logs, eventName: "PlanCreated" });
  const aSubTx = await send(A.agent, { address: SUBS, abi: subsAbi, functionName: "subscribeAsAgent", args: [aPlanEv.args.planId, A.agent.address, 2] });
  const [aSubEv] = parseEventLogs({ abi: subsAbi, logs: aSubTx.logs, eventName: "Subscribed" });
  const aCollects = [];
  for (let period = 1; period <= 2; period++) {
    if (period > 1) await sleep(62_000);
    const c = await send(A.keeper, { address: SUBS, abi: subsAbi, functionName: "collectSubscription", args: [aSubEv.args.subId] });
    const [colEv] = parseEventLogs({ abi: subsAbi, logs: c.logs, eventName: "SubscriptionCollected" });
    aCollects.push({ period, invoiceId: colEv.args.invoiceId, tx: c.hash });
  }
  check((await read(V4, v4Abi, "spentOf", [A.agent.address])) === 11_000n, "agent spent 11000 after sub collects");
  record("subscription-agent-funded", { planId: Number(aPlanEv.args.planId), subId: Number(aSubEv.args.subId), collects: aCollects });

  // ---- Gasless pay on V4 (EIP-3009) ----
  const gInv = await mkInvoice(1_500n, "v4 gasless");
  const nonce3009 = await read(V4, v4Abi, "authorizationNonce", [gInv]);
  const now = Math.floor(Date.now() / 1000);
  const sig = await A.subscriber.signTypedData({
    domain: { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: TUSD8 },
    types: { ReceiveWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    primaryType: "ReceiveWithAuthorization",
    message: { from: A.subscriber.address, to: V4, value: 1_500n, validAfter: 0n, validBefore: BigInt(now + 3600), nonce: nonce3009 },
  });
  const { v, r, s } = { v: parseInt(sig.slice(130, 132), 16), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}` };
  const gasless = await send(A.keeper, { address: V4, abi: v4Abi, functionName: "payWithAuthorization", args: [gInv, A.subscriber.address, 0n, BigInt(now + 3600), v, r, s] });
  check(await read(V4, v4Abi, "isPaid", [gInv]), "gasless invoice paid");
  record("gasless-pay-v4", { invoiceId: gInv, tx: gasless.hash, block: Number(gasless.block) });

  // ---- Zero-move netting cycle on V4 ----
  const cyc = [];
  for (const [creator, memo] of [[A.merchant, "cyc-a"], [A.merchant2, "cyc-b"], [A.subscriber, "cyc-c"]]) {
    const r2 = await send(creator, { address: V4, abi: v4Abi, functionName: "createInvoice", args: [1_000n, memo, 0n] });
    const [ev] = parseEventLogs({ abi: v4Abi, logs: r2.logs, eventName: "InvoiceCreated" });
    cyc.push(ev.args.invoiceId);
  }
  const payers = [A.merchant2.address, A.subscriber.address, A.merchant.address];
  const [, , gross, netMoved] = await read(V4, v4Abi, "previewNet", [cyc, payers]);
  check(gross === 3_000n && netMoved === 0n, "cycle preview zero-move");
  const settle = await send(A.keeper, { address: V4, abi: v4Abi, functionName: "settleNet", args: [cyc, payers, [], []] });
  record("netting-zero-move-cycle-v4", { invoiceIds: cyc, tx: settle.hash, gross: Number(gross), netMoved: Number(netMoved), block: Number(settle.block) });

  const contractBal = await read(TUSD8, erc20, "balanceOf", [V4]);
  check(contractBal === 0n, "V4 contract balance 0");
  results.contractBalance = "0";
  results.finishedAt = new Date().toISOString();
  save();
  console.log("EVIDENCE DONE");
}

main().catch((e) => { console.error("EVIDENCE FAILED:", e.shortMessage || e.message); process.exit(1); });
