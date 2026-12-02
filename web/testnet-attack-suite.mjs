// Testnet attack suite: fires real attack transactions at the DEPLOYED
// AevumPay contract on Aevum testnet and records the on-chain refusals.
// Every attack tx is expected to mine with status 0 (reverted); honest
// setup txs must mine with status 1. Results -> testnet-attack-results.json
//
// Run: node web/testnet-attack-suite.mjs
// Keys are read from ~/workspace/qday-aevum/keys/deployer.json and never printed.
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, keccak256, toBytes, parseSignature } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const RPC = "https://rpc-test.qday.info";
const CHAIN_ID = 44005;
const PAY = "0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

const payAbi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt) returns (bytes32)",
  "function pay(bytes32 invoiceId, uint256 amount)",
  "function payWithAuthorization(bytes32 invoiceId, address from, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function refund(bytes32 invoiceId)",
  "function cancelInvoice(bytes32 invoiceId)",
  "function registerAgent(string name, address agentAddress, uint256 spendLimit, uint64 expiry)",
  "function revokeAgent(address agentAddress)",
  "function payAsAgent(bytes32 invoiceId, address agentAddress)",
  "function payAsAgentWithAuthorization(bytes32 invoiceId, address agentAddress, address from, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo))",
  "error ZeroAddress()",
  "error ZeroAmount()",
  "error InvalidDueDate()",
  "error InvoiceNotFound()",
  "error AmountMismatch(bytes32 invoiceId, uint256 expected, uint256 provided)",
  "error InvoiceNotOpen(bytes32 invoiceId)",
  "error InvoiceExpired(bytes32 invoiceId)",
  "error AlreadyPaid(bytes32 invoiceId)",
  "error NotCreator(address caller)",
  "error NotPaid(bytes32 invoiceId)",
  "error EmptyName()",
  "error NameTaken(string name)",
  "error AgentAlreadyRegistered(address agent)",
  "error AgentNotFound(address agent)",
  "error AgentIsRevoked(address agent)",
  "error AgentExpired(address agent)",
  "error NotAgentOwner(address caller, address agent)",
  "error SpendLimitExceeded(address agent, uint256 spent, uint256 spendLimit, uint256 amount)",
  "error InvalidExpiry()",
  "error InvalidSpendLimit()",
]);
const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);

const keyFile = JSON.parse(readFileSync(`${homedir()}/workspace/qday-aevum/keys/deployer.json`, "utf8"));
const deployer = privateKeyToAccount(keyFile.data[0].private_key);
const agent = privateKeyToAccount(generatePrivateKey());

const chain = { id: CHAIN_ID, name: "Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ account: deployer, chain, transport: http(RPC) });
const agentWallet = createWalletClient({ account: agent, chain, transport: http(RPC) });

const results = [];
async function sendRaw(w, { to, data, value = 0n, gas = 200000n }) {
  const hash = await w.sendTransaction({ to, data, value, gas, gasPrice: 1000000000n });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  return { hash, status: receipt.status, block: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString() };
}
function errName(e) {
  let cur = e;
  const texts = [];
  while (cur) {
    if (cur.reason) return cur.reason;
    if (cur.data?.errorName === "Error" && cur.data?.args?.[0]) return cur.data.args[0];
    if (cur.data?.errorName) return cur.data.errorName;
    texts.push(String(cur.shortMessage || ""), String(cur.message || ""), String(cur.details || ""));
    if (cur.cause) { cur = cur.cause; continue; }
    break;
  }
  const joined = texts.join("\n");
  const sig = joined.match(/invalid signature/i);
  if (sig) return "InvalidSignature (token string revert)";
  const m = String(e?.shortMessage || e?.message || "").match(/reverted with the following reason:\s*(.+)/);
  if (m) return m[1].trim();
  const m2 = String(e?.shortMessage || "").match(/reverted with the following signature:\s*(.+)/);
  if (m2) return m2[1].trim();
  return e?.data?.errorName || "revert (undecoded)";
}
async function attack(label, expectedError, w, from, fn, args) {
  // 1) simulate to capture the named revert reason
  let reason = null;
  try {
    await pub.simulateContract({ address: PAY, abi: payAbi, functionName: fn, args, account: from });
    reason = "DID NOT REVERT IN SIMULATION";
  } catch (e) { reason = errName(e); }
  // 2) send the real tx with explicit gas so it mines as a status-0 refusal
  const data = encodeFunctionData({ abi: payAbi, functionName: fn, args });
  const r = await sendRaw(w, { to: PAY, data });
  const reasonOk = reason === expectedError || reason.toLowerCase().includes(expectedError.toLowerCase()) || (expectedError === "InvalidSignature" && /signature/i.test(reason));
  const pass = r.status === "reverted" && reasonOk;
  results.push({ label, kind: "attack", expectedError, observedError: reason, tx: r.hash, status: r.status, block: r.block, gasUsed: r.gasUsed, pass });
  console.log(`${pass ? "REFUSED ✓" : "FAIL ✗"} ${label}: ${reason} tx=${r.hash}`);
  return pass;
}
async function honest(label, w, fn, args, abi = payAbi, to = PAY) {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const r = await sendRaw(w, { to, data });
  const pass = r.status === "success";
  results.push({ label, kind: "honest", tx: r.hash, status: r.status, block: r.block, gasUsed: r.gasUsed, pass });
  console.log(`${pass ? "OK ✓" : "FAIL ✗"} ${label} tx=${r.hash}`);
  return r;
}

const now = Math.floor(Date.now() / 1000);
const HALF = 500000n; // 0.5 tUSD8
const nonce0 = await pub.getTransactionCount({ address: deployer.address });
// invoice ids are keccak256(creator, nonce) with a per-creator counter starting
// at the creator's current on-chain invoice count; read it from the first create.
// Create an invoice and read its id from the InvoiceCreated log topic.
async function createInvoiceWithId(amount, memo) {
  const data = encodeFunctionData({ abi: payAbi, functionName: "createInvoice", args: [amount, memo, 0n] });
  const hash = await wallet.sendTransaction({ to: PAY, data, gas: 200000n, gasPrice: 1000000000n });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const log = receipt.logs.find((l) => l.address.toLowerCase() === PAY.toLowerCase());
  const id = log.topics[1];
  results.push({ label: `createInvoice ${memo}`, kind: "honest", tx: hash, status: receipt.status, block: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString(), pass: receipt.status === "success", invoiceId: id });
  console.log(`OK ✓ createInvoice ${memo} id=${id} tx=${hash}`);
  return id;
}

console.log(`deployer=${deployer.address} agent=${agent.address} nonce=${nonce0}`);
// fund agent with gas
{
  const r = await sendRaw(wallet, { to: agent.address, data: "0x", value: 10000000000000000n, gas: 21000n });
  results.push({ label: "fund agent gas 0.01 tQDAY", kind: "honest", tx: r.hash, status: r.status, block: r.block, gasUsed: r.gasUsed, pass: r.status === "success" });
  console.log(`OK ✓ fund agent gas tx=${r.hash}`);
}

const agentName = `attack-suite-${now}`;
const id1 = await createInvoiceWithId(HALF, "attack-suite honest pay");
const id2 = await createInvoiceWithId(HALF, "attack-suite target");
const id3 = await createInvoiceWithId(2000000n, "attack-suite over-limit");
await honest("approve tUSD8", wallet, "approve", [PAY, 5000000n], erc20Abi, TUSD8);
await honest("pay id1 (honest)", wallet, "pay", [id1, HALF]);
await honest("registerAgent limit 1 tUSD8", wallet, "registerAgent", [agentName, agent.address, 1000000n, BigInt(now + 30 * 86400)]);

const ghost = keccak256(toBytes("ghost-invoice"));
await attack("pay wrong amount +1", "AmountMismatch", wallet, deployer.address, "pay", [id2, HALF + 1n]);
await attack("pay zero amount", "AmountMismatch", wallet, deployer.address, "pay", [id2, 0n]);
await attack("pay nonexistent invoice", "InvoiceNotFound", wallet, deployer.address, "pay", [ghost, HALF]);
await attack("pay already-paid invoice", "AlreadyPaid", wallet, deployer.address, "pay", [id1, HALF]);
await attack("payAsAgent impersonation by non-agent", "NotAgentOwner", wallet, deployer.address, "payAsAgent", [id2, agent.address]);
await attack("agent pays over-limit invoice (2 > 1 limit)", "SpendLimitExceeded", agentWallet, agent.address, "payAsAgent", [id3, agent.address]);
await attack("refund unpaid invoice", "NotPaid", wallet, deployer.address, "refund", [id2]);
await attack("cancel paid invoice", "InvoiceNotOpen", wallet, deployer.address, "cancelInvoice", [id1]);
const GARBAGE32 = "0x" + "00".repeat(31) + "01";
await attack("gasless pay with garbage signature", "InvalidSignature", wallet, deployer.address, "payWithAuthorization", [id2, deployer.address, 0n, BigInt(now + 3600), 27, GARBAGE32, GARBAGE32]);
await attack("register duplicate agent name", "NameTaken", wallet, deployer.address, "registerAgent", [agentName, deployer.address, 1000000n, BigInt(now + 30 * 86400)]);
await attack("create zero-amount invoice", "ZeroAmount", wallet, deployer.address, "createInvoice", [0n, "zero", 0n]);
await attack("register agent with past expiry", "InvalidExpiry", wallet, deployer.address, "registerAgent", [`past-${now}`, deployer.address, 1000000n, BigInt(now - 10)]);

// sign a valid gasless agent authorization, then revoke, then submit -> refused
const nonce = await pub.readContract({ address: PAY, abi: payAbi, functionName: "authorizationNonce", args: [id2] });
const sig = await deployer.signTypedData({
  domain: { name: "tUSD8", version: "2", chainId: CHAIN_ID, verifyingContract: TUSD8 },
  types: { ReceiveWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ] },
  primaryType: "ReceiveWithAuthorization",
  message: { from: deployer.address, to: PAY, value: HALF, validAfter: 0n, validBefore: BigInt(now + 3600), nonce },
});
const { v, r, s } = parseSignature(sig);
await honest("revokeAgent", wallet, "revokeAgent", [agent.address]);
await attack("revoked agent pays", "AgentIsRevoked", agentWallet, agent.address, "payAsAgent", [id2, agent.address]);
await attack("gasless agent pay after revoke (pre-signed)", "AgentIsRevoked", wallet, deployer.address, "payAsAgentWithAuthorization", [id2, agent.address, deployer.address, 0n, BigInt(now + 3600), Number(v), r, s]);

await honest("cancel id2", wallet, "cancelInvoice", [id2]);
await attack("pay cancelled invoice", "InvoiceNotOpen", wallet, deployer.address, "pay", [id2, HALF]);
await honest("refund id1", wallet, "refund", [id1]);
await attack("double refund", "NotPaid", wallet, deployer.address, "refund", [id1]);
await attack("pay refunded invoice", "InvoiceNotOpen", wallet, deployer.address, "pay", [id1, HALF]);

const bal = await pub.readContract({ address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: [deployer.address] });
const contractBal = await pub.readContract({ address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: [PAY] });
const attacks = results.filter((x) => x.kind === "attack");
const summary = {
  date: new Date().toISOString(),
  contract: PAY,
  chainId: CHAIN_ID,
  deployer: deployer.address,
  agent: agent.address,
  attacksTotal: attacks.length,
  attacksRefused: attacks.filter((x) => x.pass).length,
  honestTotal: results.filter((x) => x.kind === "honest").length,
  honestPassed: results.filter((x) => x.kind === "honest" && x.pass).length,
  deployerTusd8After: bal.toString(),
  contractTusd8After: contractBal.toString(),
  results,
};
writeFileSync(new URL("../tools/testnet-attack-results.json", import.meta.url), JSON.stringify(summary, null, 2));
console.log(`\nSUMMARY attacks refused ${summary.attacksRefused}/${summary.attacksTotal}, honest ${summary.honestPassed}/${summary.honestTotal}, contract balance=${contractBal}`);
if (summary.attacksRefused !== summary.attacksTotal || summary.honestPassed !== summary.honestTotal) process.exit(1);

