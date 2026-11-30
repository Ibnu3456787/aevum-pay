// E2E for Aevum Pay on local anvil (chain 31337) + MockUSD8.
// Deploys fresh contracts, then runs the 10 flows from the frontend brief:
//  (1) create invoice  (2) standard pay  (3) gasless pay via /api/relay
//  (4) register agent + payAsAgent  (5) agent gasless via relay
//  (6) revoke -> revert  (7) spend limit exceeded -> revert
//  (8) refund  (9) cancel  (10) activity + receipt reads.
// Plus: verifies the relay's rails (wrong amount / already paid / bad kind).
//
// Prerequisites: `anvil` on 127.0.0.1:8545 and the Next dev server running with:
//   NEXT_PUBLIC_NETWORKS=local NEXT_PUBLIC_CHECKOUT_LOCAL=<AevumPay from this run>
//   RELAYER_PRIVATE_KEY=<anvil account 0 key> pnpm dev   (port 3000)
// This script prints the deployed addresses first — start the dev server with
// NEXT_PUBLIC_CHECKOUT_LOCAL set to the AevumPay address, then re-run with
//   E2E_REUSE=1 node e2e-local.mjs
// to run the flows against the already-deployed contracts
// (it reuses ./e2e-contracts.json; E2E_REUSE=1 is the flag — the
//  E2E_CONTRACTS_JSON name in an older version of this comment was wrong).
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, formatUnits, keccak256, encodeAbiParameters, parseEventLogs } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const RPC = process.env.E2E_RPC ?? "http://127.0.0.1:8545";
const RELAY = process.env.E2E_RELAY ?? "http://127.0.0.1:3000/api/relay";
const ART = new URL("../contracts/out/", import.meta.url).pathname;
const load = (p) => JSON.parse(readFileSync(`${ART}${p}`, "utf8"));

const mockArt = load("MockUSD8.sol/MockUSD8.json");
const payArt = load("AevumPay.sol/AevumPay.json");
const MOCK_ABI = mockArt.abi;
const PAY_ABI = payArt.abi;

const chain = { id: 31337, name: "Local (anvil)", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const transport = http(RPC);
const publicClient = createPublicClient({ chain, transport });

const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const deployer = privateKeyToAccount(DEPLOYER_KEY);
const deployerClient = createWalletClient({ account: deployer, chain, transport });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
async function expectRevert(name, fn, match) {
  try {
    await fn();
    check(name, false, "expected revert but call succeeded");
  } catch (e) {
    const msg = String(e?.message ?? e);
    check(name, !match || new RegExp(match, "i").test(msg), match ? `reverted (${msg.slice(0, 120)})` : "reverted as expected");
  }
}

async function main() {
  // --- actors: fresh keys, funded by the anvil deployer ---
  const runTag = Math.random().toString(36).slice(2, 8); // agent names are globally unique on-chain
  const seller = privateKeyToAccount(generatePrivateKey());
  const buyer = privateKeyToAccount(generatePrivateKey());
  const owner = privateKeyToAccount(generatePrivateKey());
  const agent = privateKeyToAccount(generatePrivateKey());
  const mkClient = (a) => createWalletClient({ account: a, chain, transport });
  const sellerC = mkClient(seller), buyerC = mkClient(buyer), ownerC = mkClient(owner), agentC = mkClient(agent);
  for (const a of [seller, buyer, owner, agent]) {
    const h = await deployerClient.sendTransaction({ to: a.address, value: 10n ** 18n });
    await publicClient.waitForTransactionReceipt({ hash: h });
  }

  // --- deploy MockUSD8 + AevumPay (or reuse a previous deploy on the same anvil) ---
  const reusePath = new URL("./e2e-contracts.json", import.meta.url);
  let token, pay, deployBlock;
  if (process.env.E2E_REUSE === "1") {
    const saved = JSON.parse(readFileSync(reusePath, "utf8"));
    token = saved.token; pay = saved.aevumPay; deployBlock = BigInt(saved.deployBlock);
    console.log(`Reusing deploy — MockUSD8: ${token}\nAevumPay: ${pay}\ndeployBlock: ${deployBlock}`);
  } else {
    const mockHash = await deployerClient.deployContract({ abi: MOCK_ABI, bytecode: mockArt.bytecode.object, args: [] });
    const mockRc = await publicClient.waitForTransactionReceipt({ hash: mockHash });
    token = mockRc.contractAddress;
    const payHash = await deployerClient.deployContract({ abi: PAY_ABI, bytecode: payArt.bytecode.object, args: [token] });
    const payRc = await publicClient.waitForTransactionReceipt({ hash: payHash });
    pay = payRc.contractAddress;
    deployBlock = payRc.blockNumber;
    console.log(`MockUSD8: ${token}\nAevumPay: ${pay}\ndeployBlock: ${deployBlock}`);
    writeFileSync(reusePath, JSON.stringify({ token, aevumPay: pay, deployBlock: deployBlock.toString() }, null, 2));
  }

  // --- fund buyer + owner with MockUSD8 ---
  for (const [to, amt] of [[buyer.address, 1000n], [owner.address, 1000n]]) {
    const h = await deployerClient.writeContract({ address: token, abi: MOCK_ABI, functionName: "mint", args: [to, parseUnits(amt.toString(), 6)] });
    await publicClient.waitForTransactionReceipt({ hash: h });
  }

  const invoiceOf = (id) => publicClient.readContract({ address: pay, abi: PAY_ABI, functionName: "invoiceOf", args: [id] });
  const statusOf = (id) => publicClient.readContract({ address: pay, abi: PAY_ABI, functionName: "statusOf", args: [id] });
  async function createInvoice(client, amount, memo) {
    const h = await client.writeContract({ address: pay, abi: PAY_ABI, functionName: "createInvoice", args: [amount, memo, 0n] });
    const rc = await publicClient.waitForTransactionReceipt({ hash: h });
    const [log] = parseEventLogs({ abi: PAY_ABI, logs: rc.logs, eventName: "InvoiceCreated" });
    return { id: log.args.invoiceId, hash: h };
  }
  async function signEip3009(signer, from, value, invoiceId) {
    const nonce = await publicClient.readContract({ address: pay, abi: PAY_ABI, functionName: "authorizationNonce", args: [invoiceId] });
    const validAfter = 0n;
    const validBefore = BigInt(Math.floor(Date.now() / 1000) + 600);
    const signature = await signer.signTypedData({
      domain: { name: "tUSD8", version: "2", chainId: 31337, verifyingContract: token },
      types: { ReceiveWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" } ] },
      primaryType: "ReceiveWithAuthorization",
      message: { from, to: pay, value, validAfter, validBefore, nonce },
    });
    return { signature, validAfter, validBefore };
  }
  async function relay(body) {
    const res = await fetch(RELAY, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, ...data };
  }

  // (1) create invoice
  const amt1 = parseUnits("10", 6);
  const inv1 = await createInvoice(sellerC, amt1, "Logo design — final");
  const inv1Data = await invoiceOf(inv1.id);
  check("1 create invoice", inv1Data.amount === amt1 && inv1Data.creator.toLowerCase() === seller.address.toLowerCase(), `id=${inv1.id.slice(0, 18)}…`);

  // (2) standard pay: buyer approves exact amount, then pays
  {
    const h1 = await buyerC.writeContract({ address: token, abi: MOCK_ABI, functionName: "approve", args: [pay, amt1] });
    await publicClient.waitForTransactionReceipt({ hash: h1 });
    const sim = await publicClient.simulateContract({ account: buyer, address: pay, abi: PAY_ABI, functionName: "pay", args: [inv1.id, amt1] });
    const h2 = await buyerC.writeContract(sim.request);
    const rc = await publicClient.waitForTransactionReceipt({ hash: h2 });
    const st = await statusOf(inv1.id);
    const sellerBal = await publicClient.readContract({ address: token, abi: MOCK_ABI, functionName: "balanceOf", args: [seller.address] });
    check("2 standard pay", rc.status === "success" && Number(st) === 1 && sellerBal === amt1, `status=${st} sellerBal=${formatUnits(sellerBal, 6)}`);
  }

  // (3) gasless human pay via relayer
  const amt3 = parseUnits("5", 6);
  const inv3 = await createInvoice(sellerC, amt3, "Gasless test");
  {
    const { signature, validAfter, validBefore } = await signEip3009(buyer, buyer.address, amt3, inv3.id);
    const r = await relay({ chainId: 31337, kind: "human", invoiceId: inv3.id, from: buyer.address, amount: amt3.toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
    let paid = false;
    if (r.ok && r.hash) {
      const rc = await publicClient.waitForTransactionReceipt({ hash: r.hash });
      paid = rc.status === "success" && Number(await statusOf(inv3.id)) === 1;
    }
    check("3 gasless pay via relayer", paid, r.ok ? `tx=${String(r.hash).slice(0, 18)}…` : `relay refused: ${r.error}`);
  }

  // (4) register agent + payAsAgent
  const limit = parseUnits("50", 6);
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
  {
    const h = await ownerC.writeContract({ address: pay, abi: PAY_ABI, functionName: "registerAgent", args: [`checkout-bot-${runTag}`, agent.address, limit, expiry] });
    await publicClient.waitForTransactionReceipt({ hash: h });
    const h2 = await ownerC.writeContract({ address: token, abi: MOCK_ABI, functionName: "approve", args: [pay, limit] });
    await publicClient.waitForTransactionReceipt({ hash: h2 });
  }
  const amt4 = parseUnits("20", 6);
  const inv4 = await createInvoice(sellerC, amt4, "Agent pays");
  {
    const sim = await publicClient.simulateContract({ account: agent, address: pay, abi: PAY_ABI, functionName: "payAsAgent", args: [inv4.id, agent.address] });
    const h = await agentC.writeContract(sim.request);
    const rc = await publicClient.waitForTransactionReceipt({ hash: h });
    const spent = await publicClient.readContract({ address: pay, abi: PAY_ABI, functionName: "spentOf", args: [agent.address] });
    check("4 register agent + payAsAgent", rc.status === "success" && Number(await statusOf(inv4.id)) === 1 && spent === amt4, `spent=${formatUnits(spent, 6)}`);
  }

  // (5) agent gasless via relayer
  const amt5 = parseUnits("15", 6);
  const inv5 = await createInvoice(sellerC, amt5, "Agent gasless");
  {
    const { signature, validAfter, validBefore } = await signEip3009(owner, owner.address, amt5, inv5.id);
    const r = await relay({ chainId: 31337, kind: "agent", invoiceId: inv5.id, agentAddress: agent.address, from: owner.address, amount: amt5.toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
    let paid = false;
    if (r.ok && r.hash) {
      const rc = await publicClient.waitForTransactionReceipt({ hash: r.hash });
      paid = rc.status === "success" && Number(await statusOf(inv5.id)) === 1;
    }
    const spent = await publicClient.readContract({ address: pay, abi: PAY_ABI, functionName: "spentOf", args: [agent.address] });
    check("5 agent gasless via relayer", paid && spent === amt4 + amt5, r.ok ? `spent=${formatUnits(spent, 6)}` : `relay refused: ${r.error}`);
  }

  // (6) revoke agent -> payAsAgent reverts
  {
    const h = await ownerC.writeContract({ address: pay, abi: PAY_ABI, functionName: "revokeAgent", args: [agent.address] });
    await publicClient.waitForTransactionReceipt({ hash: h });
    const inv6 = await createInvoice(sellerC, parseUnits("1", 6), "After revoke");
    await expectRevert("6 revoke agent -> payAsAgent reverts", async () => {
      await publicClient.simulateContract({ account: agent, address: pay, abi: PAY_ABI, functionName: "payAsAgent", args: [inv6.id, agent.address] });
    }, "AgentIsRevoked");
  }

  // (7) spend limit exceeded -> reverts
  {
    const agent2 = privateKeyToAccount(generatePrivateKey());
    const h0 = await deployerClient.sendTransaction({ to: agent2.address, value: 10n ** 18n });
    await publicClient.waitForTransactionReceipt({ hash: h0 });
    const agent2C = mkClient(agent2);
    const h = await ownerC.writeContract({ address: pay, abi: PAY_ABI, functionName: "registerAgent", args: [`tiny-bot-${runTag}`, agent2.address, parseUnits("5", 6), expiry] });
    await publicClient.waitForTransactionReceipt({ hash: h });
    const inv7 = await createInvoice(sellerC, parseUnits("10", 6), "Over limit");
    await expectRevert("7 spend limit exceeded -> reverts", async () => {
      await publicClient.simulateContract({ account: agent2, address: pay, abi: PAY_ABI, functionName: "payAsAgent", args: [inv7.id, agent2.address] });
    }, "SpendLimitExceeded");
  }

  // (8) refund a paid invoice
  {
    const before = await publicClient.readContract({ address: token, abi: MOCK_ABI, functionName: "balanceOf", args: [buyer.address] });
    const h1 = await sellerC.writeContract({ address: token, abi: MOCK_ABI, functionName: "approve", args: [pay, amt1] });
    await publicClient.waitForTransactionReceipt({ hash: h1 });
    const h = await sellerC.writeContract({ address: pay, abi: PAY_ABI, functionName: "refund", args: [inv1.id] });
    const rc = await publicClient.waitForTransactionReceipt({ hash: h });
    const after = await publicClient.readContract({ address: token, abi: MOCK_ABI, functionName: "balanceOf", args: [buyer.address] });
    check("8 refund", rc.status === "success" && Number(await statusOf(inv1.id)) === 2 && after - before === amt1, `buyer +${formatUnits(after - before, 6)}`);
  }

  // (9) cancel an open invoice
  {
    const inv9 = await createInvoice(sellerC, parseUnits("7", 6), "To cancel");
    const h = await sellerC.writeContract({ address: pay, abi: PAY_ABI, functionName: "cancelInvoice", args: [inv9.id] });
    const rc = await publicClient.waitForTransactionReceipt({ hash: h });
    const st = await statusOf(inv9.id);
    let payReverted = false;
    try {
      await publicClient.simulateContract({ account: buyer, address: pay, abi: PAY_ABI, functionName: "pay", args: [inv9.id, parseUnits("7", 6)] });
    } catch { payReverted = true; }
    check("9 cancel invoice", rc.status === "success" && Number(st) === 3 && payReverted, `status=${st} payReverted=${payReverted}`);
  }

  // (10) activity + receipt reads
  {
    // Count per event by decoding ALL logs once: getLogs with eventName alone
    // returned the unfiltered log set (115/115 on the 30 Nov re-run), so the
    // per-event counts must come from parseEventLogs, not from getLogs.
    const allLogs = await publicClient.getLogs({ address: pay, fromBlock: deployBlock, toBlock: "latest" });
    const logs = parseEventLogs({ abi: PAY_ABI, logs: allLogs, eventName: "Paid" });
    const created = parseEventLogs({ abi: PAY_ABI, logs: allLogs, eventName: "InvoiceCreated" });
    const r3 = await invoiceOf(inv3.id);
    // Counts are cumulative across runs (reuse mode re-runs flows 1-2), so assert lower bounds.
    const receiptOk = logs.length >= 3 && created.length >= 6 && r3.payer.toLowerCase() === buyer.address.toLowerCase() && r3.amount === amt3;
    check("10 activity + receipt reads", receiptOk, `Paid logs=${logs.length} Created logs=${created.length} receipt payer ok=${r3.payer.toLowerCase() === buyer.address.toLowerCase()}`);
  }

  // Relay rails: wrong amount refused, already-paid refused, unknown kind refused
  {
    const invX = await createInvoice(sellerC, parseUnits("3", 6), "Rails test");
    const { signature, validAfter, validBefore } = await signEip3009(buyer, buyer.address, parseUnits("3", 6), invX.id);
    const wrongAmt = await relay({ chainId: 31337, kind: "human", invoiceId: invX.id, from: buyer.address, amount: parseUnits("1", 6).toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
    check("rail wrong amount refused", !wrongAmt.ok && /amount/i.test(wrongAmt.error ?? ""), `status=${wrongAmt.status} err=${wrongAmt.error}`);
    const badKind = await relay({ chainId: 31337, kind: "nonsense", invoiceId: invX.id, from: buyer.address, amount: parseUnits("3", 6).toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
    check("rail unknown kind refused", !badKind.ok, `status=${badKind.status}`);
    // pay it for real, then try relaying again -> already paid.
    // Use the OWNER as the caller for the repeat attempt: the buyer already
    // hit the per-payer rate limit (3/min) with the earlier rail checks, and
    // the relayer's status gate runs before signature verification, so any
    // well-formed request for a paid invoice must get 409.
    const r = await relay({ chainId: 31337, kind: "human", invoiceId: invX.id, from: buyer.address, amount: parseUnits("3", 6).toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
    if (r.ok && r.hash) await publicClient.waitForTransactionReceipt({ hash: r.hash });
    // The relayer holds an in-flight guard for 120s after a submit (it prevents
    // a duplicate submit while the first tx is still unmined), so wait it out
    // before probing the already-paid gate.
    console.log("waiting 125s for the relayer in-flight window to clear…");
    await new Promise((res) => setTimeout(res, 125_000));
    const { signature: sig2, validAfter: va2, validBefore: vb2 } = await signEip3009(owner, owner.address, parseUnits("3", 6), invX.id);
    const again = await relay({ chainId: 31337, kind: "human", invoiceId: invX.id, from: owner.address, amount: parseUnits("3", 6).toString(), validAfter: va2.toString(), validBefore: vb2.toString(), signature: sig2 });
    check("rail already-paid refused", !again.ok && /paid/i.test(again.error ?? ""), `status=${again.status} err=${again.error}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log("FAILED:", failed.map((f) => f.name).join(", ")); process.exit(1); }
}

main().catch((e) => { console.error("E2E crashed:", e); process.exit(1); });
