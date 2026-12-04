#!/usr/bin/env node
/**
 * Agent example — @aevum-pay/sdk on QDay Aevum testnet (44005).
 *
 *   node agent-example.mjs
 *
 * Flow: owner registers an AI agent with a 0.005 tUSD8 spend cap and a payee
 * allowlist → agent pays a 0.003 invoice (funds pull from the owner, cap
 * enforced on-chain) → owner revokes → the agent's next payment reverts
 * (proven both by simulation and by an on-chain reverted receipt).
 * Testnet only; throwaway keys (see _sdk-shared.mjs).
 */
import { encodeFunctionData, parseEventLogs } from "viem";
import { InvoiceStatus, aevumPayAbi, expiryIn } from "@aevum-pay/sdk";
import {
  AEVUM_PAY_ADDRESS,
  check,
  clientFor,
  formatTusd8,
  fundActors,
  loadActors,
  printResult,
  publicClient,
  step,
  txUrl,
  tusd8,
} from "./_sdk-shared.mjs";

const actors = loadActors();
await fundActors(actors);
const merchant = clientFor(actors.merchant);
const owner = clientFor(actors.owner);
const agent = clientFor(actors.agent);
console.log(`merchant ${actors.merchant.address}\nowner    ${actors.owner.address}\nagent    ${actors.agent.address}`);

step("1. merchant creates an invoice (0.003 tUSD8)");
const created = await merchant.createInvoice({ amount: tusd8("0.003"), memo: "sdk agent example: task-1" });
console.log(`invoiceId ${created.invoiceId}\ncreate tx ${txUrl(created.hash)}`);

step("2. owner registers the agent (cap 0.005 tUSD8, 1-day expiry, payee allowlist)");
const agentName = `sdk-agent-${Date.now()}`; // names are unique among active agents
const registered = await owner.registerAgent({
  name: agentName,
  agent: actors.agent.address,
  spendLimit: tusd8("0.005"),
  expiry: expiryIn(86_400),
});
console.log(`registerAgent tx ${txUrl(registered.hash)} (name ${agentName})`);
const allowlistOnly = await owner.setAgentAllowlistOnly(actors.agent.address, true);
console.log(`setAgentAllowlistOnly tx ${txUrl(allowlistOnly.hash)}`);
const payeeSet = await owner.setAgentPayee(actors.agent.address, actors.merchant.address, true);
console.log(`setAgentPayee tx ${txUrl(payeeSet.hash)}`);
check(await owner.isAgentActive(actors.agent.address), "agent is active");
check(await owner.isPayeeAllowed(actors.agent.address, actors.merchant.address), "merchant is on the agent allowlist");
const agentRecord = await owner.agentOf(actors.agent.address);
check(agentRecord.owner === actors.owner.address && agentRecord.spendLimit === tusd8("0.005"), "agentOf shows owner + 0.005 cap");

step("3. owner approves the cap; agent pays the invoice");
const approval = await owner.approveToken(tusd8("0.005"));
console.log(`owner approve tx ${txUrl(approval.hash)}`);
const merchantBefore = await merchant.tokenBalance(actors.merchant.address);
const ownerBefore = await owner.tokenBalance(actors.owner.address);
const agentPaid = await agent.payAsAgent(created.invoiceId);
console.log(`payAsAgent tx ${txUrl(agentPaid.hash)} (gasUsed ${agentPaid.gasUsed}, signed by agent key)`);
const [agentLog] = parseEventLogs({ abi: aevumPayAbi, logs: agentPaid.receipt.logs, eventName: "AgentPayment" });
check(agentLog?.args.agent === actors.agent.address, "AgentPayment event names the agent");
check(agentLog?.args.owner === actors.owner.address, "AgentPayment event names the owner");
check((await owner.spentOf(actors.agent.address)) === tusd8("0.003"), "spentOf == 0.003 (gross accounting)");
check((await owner.remainingSpend(actors.agent.address)) === tusd8("0.002"), "remainingSpend == 0.002");
check((await merchant.tokenBalance(actors.merchant.address)) - merchantBefore === tusd8("0.003"), "merchant +0.003");
check(ownerBefore - (await owner.tokenBalance(actors.owner.address)) === tusd8("0.003"), "owner -0.003 (agent holds no funds)");
check((await owner.custodyBalance()) === 0n, "contract holds 0 tUSD8");

step("4. owner revokes; agent payment now reverts");
const created2 = await merchant.createInvoice({ amount: tusd8("0.001"), memo: "sdk agent example: after revoke" });
console.log(`invoiceId ${created2.invoiceId}\ncreate tx ${txUrl(created2.hash)}`);
const revoked = await owner.revokeAgent(actors.agent.address);
console.log(`revokeAgent tx ${txUrl(revoked.hash)}`);
check(!(await owner.isAgentActive(actors.agent.address)), "agent is inactive after revoke");

// Simulation first (the SDK's fail-closed path): expect AgentIsRevoked.
let simError = "";
try {
  await publicClient.simulateContract({
    address: AEVUM_PAY_ADDRESS,
    abi: aevumPayAbi,
    functionName: "payAsAgent",
    args: [created2.invoiceId, actors.agent.address],
    account: actors.agent.address,
  });
} catch (e) {
  simError = e.shortMessage || e.message || "";
}
check(/AgentIsRevoked/.test(simError) || /revert/i.test(simError), `simulation reverts (${simError.slice(0, 90)}…)`);

// Broadcast the doomed call once to prove the on-chain revert (tiny testnet gas).
const { createWalletClient, http } = await import("viem");
const { aevumTestnet } = await import("@aevum-pay/sdk");
const agentWallet = createWalletClient({ account: actors.agent, chain: aevumTestnet, transport: http() });
const doomedHash = await agentWallet.sendTransaction({
  to: AEVUM_PAY_ADDRESS,
  data: encodeFunctionData({
    abi: aevumPayAbi,
    functionName: "payAsAgent",
    args: [created2.invoiceId, actors.agent.address],
  }),
  type: "legacy",
  gas: 1_000_000n,
  gasPrice: 2_000_000n,
});
const doomedReceipt = await publicClient.waitForTransactionReceipt({ hash: doomedHash });
console.log(`reverted tx ${txUrl(doomedHash)}`);
check(doomedReceipt.status === "reverted", "on-chain receipt status == reverted");
check((await merchant.statusOf(created2.invoiceId)) === InvoiceStatus.Open, "invoice 2 is still Open (nothing moved)");
check((await owner.spentOf(actors.agent.address)) === tusd8("0.003"), `spentOf unchanged at ${formatTusd8(await owner.spentOf(actors.agent.address))}`);

printResult({
  example: "agent",
  createTx: created.hash,
  registerAgentTx: registered.hash,
  setAgentAllowlistOnlyTx: allowlistOnly.hash,
  setAgentPayeeTx: payeeSet.hash,
  ownerApproveTx: approval.hash,
  payAsAgentTx: agentPaid.hash,
  invoiceId: created.invoiceId,
  createTx2: created2.hash,
  revokeAgentTx: revoked.hash,
  revertedPayTx: doomedHash,
  invoiceId2: created2.invoiceId,
});
