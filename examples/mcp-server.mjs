#!/usr/bin/env node
/**
 * Minimal MCP server (stdio, JSON-RPC 2.0) that lets an AI assistant use
 * Aevum Pay on the QDay Aevum testnet with a scoped agent key.
 *
 * The server holds ONE testnet key: either an agent key (AGENT_PRIVATE_KEY +
 * AGENT_ADDRESS, pays via payAsAgent / settleNetAsAgent inside its on-chain
 * spend limit) or a plain payer/merchant key for create/status calls.
 * It can never exceed the agent's on-chain rails — the contract enforces them.
 *
 * Env:
 *   RPC_URL            default https://rpc-test.qday.info
 *   AEVUMPAY_V4        AevumPayV4 address (preferred; default is the verified
 *                      testnet deployment — enables netting, approval-queue,
 *                      CoP name and identity tools)
 *   AEVUMPAY_V2        AevumPayV2 address (fallback; netting tools only)
 *   AEVUMPAY_V1        AevumPay v1 address (fallback for status/create/pay)
 *   AGENT_PRIVATE_KEY  throwaway testnet key (never a real wallet)
 *   AGENT_ADDRESS      the registered agent address for AGENT_PRIVATE_KEY
 *
 * Claude Code:  claude mcp add aevum-pay -- node examples/mcp-server.mjs
 * (run from the repo root after `cd examples && npm install`).
 */
import { createInterface } from "node:readline";
import {
  createPublicClient, createWalletClient, http, parseAbi, isAddress, isHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = process.env.RPC_URL || "https://rpc-test.qday.info";
const V4 = process.env.AEVUMPAY_V4 || "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";
const V2 = process.env.AEVUMPAY_V2;
const V1 = process.env.AEVUMPAY_V1 || "0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13";
const CONTRACT = V4 || V2 || V1;
const NETTING = V4 || V2;
const AGENT_ADDRESS = process.env.AGENT_ADDRESS;

const invoiceTuple = V4 || V2
  ? "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo, bytes32 pqAttestationHash))"
  : "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo))";
const agentTuple = V4
  ? "function agentOf(address agentAddress) view returns ((address owner, address agentAddress, string name, uint256 spendLimit, uint256 spent, uint64 expiry, bool revoked, bool allowlistOnly, address parent, address guardian, uint8 depth, uint256 autoApproveLimit))"
  : V2
    ? "function agentOf(address agentAddress) view returns ((address owner, address agentAddress, string name, uint256 spendLimit, uint256 spent, uint64 expiry, bool revoked, bool allowlistOnly))"
    : "function agentOf(address agentAddress) view returns ((address owner, address agentAddress, string name, uint256 spendLimit, uint256 spent, uint64 expiry, bool revoked))";

const abi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt) returns (bytes32)",
  "function payAsAgent(bytes32 invoiceId, address agentAddress)",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  invoiceTuple,
  agentTuple,
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function netSetHash(bytes32[] invoiceIds, address[] payers) view returns (bytes32)",
  "function settleNetAsAgent(bytes32[] invoiceIds, address[] payers, address agentAddress, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "function nameOf(address merchant) view returns (string)",
  "function merchantOfSkeleton(string name) view returns (address)",
  "function pendingNameChangeOf(address merchant) view returns (string newName, uint64 executeAfter)",
  "function requestAgentPayment(bytes32 invoiceId, address agentAddress) returns (uint256)",
  "function agentIdentityOf(address agentAddress) view returns (address registry, uint256 identityId)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
]);

const chain = {
  id: 44005, name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
};
const pub = createPublicClient({ chain, transport: http(RPC) });
const account = process.env.AGENT_PRIVATE_KEY
  ? privateKeyToAccount(process.env.AGENT_PRIVATE_KEY.startsWith("0x") ? process.env.AGENT_PRIVATE_KEY : `0x${process.env.AGENT_PRIVATE_KEY}`)
  : undefined;
const wallet = account ? createWalletClient({ account, chain, transport: http(RPC) }) : undefined;

const STATUS = ["Open", "Paid", "Refunded", "Cancelled", "Expired"];
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/** Aevum's eth_estimateGas underestimates ~2-2.6x; pad explicit limits (see ONCHAIN-EVIDENCE §C). */
async function send(call) {
  if (!wallet) throw new Error("AGENT_PRIVATE_KEY is not set; this server is read-only.");
  const gas = await pub.estimateGas({ ...call, account: account.address });
  const hash = await wallet.writeContract({ ...call, type: "legacy", gas: (gas * 3n) / 1n });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`transaction reverted: ${hash}`);
  return { hash, gasUsed: receipt.gasUsed.toString(), block: receipt.blockNumber.toString() };
}

const tools = [
  {
    name: "aevum_invoice_status",
    description: "Read an invoice (creator, payer, amount, status, memo) from AevumPay on Aevum testnet.",
    inputSchema: { type: "object", properties: { invoiceId: { type: "string" } }, required: ["invoiceId"] },
    async run({ invoiceId }) {
      const inv = await pub.readContract({ address: CONTRACT, abi, functionName: "invoiceOf", args: [invoiceId] });
      const status = await pub.readContract({ address: CONTRACT, abi, functionName: "statusOf", args: [invoiceId] });
      return { invoiceId, contract: CONTRACT, ...inv, status: STATUS[Number(status)] };
    },
  },
  {
    name: "aevum_create_invoice",
    description: "Create an invoice (amount in tUSD8 base units, 6 decimals; dueAt unix seconds, 0 = no expiry). Returns the invoiceId and payment link path.",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "string" }, memo: { type: "string" }, dueAt: { type: "number" } },
      required: ["amount", "memo"],
    },
    async run({ amount, memo, dueAt = 0 }) {
      const sim = await pub.simulateContract({
        address: CONTRACT, abi, functionName: "createInvoice",
        args: [BigInt(amount), memo, BigInt(dueAt)], account: account.address,
      });
      const tx = await send({ address: CONTRACT, abi, functionName: "createInvoice", args: [BigInt(amount), memo, BigInt(dueAt)] });
      return { invoiceId: sim.result, payPath: `/pay/${sim.result}`, ...tx };
    },
  },
  {
    name: "aevum_pay_as_agent",
    description: "Pay an invoice as the registered agent (payAsAgent). The contract enforces the agent's spend limit, expiry, revoke state and payee allowlist; the agent can only settle real invoices at their exact amounts.",
    inputSchema: { type: "object", properties: { invoiceId: { type: "string" } }, required: ["invoiceId"] },
    async run({ invoiceId }) {
      if (!AGENT_ADDRESS || !isAddress(AGENT_ADDRESS)) throw new Error("AGENT_ADDRESS is not set.");
      return send({ address: CONTRACT, abi, functionName: "payAsAgent", args: [invoiceId, AGENT_ADDRESS] });
    },
  },
  {
    name: "aevum_preview_net",
    description: "Preview a non-custodial netting settlement (AevumPayV4/V2): parties, net positions, gross and the amount that would actually move.",
    inputSchema: {
      type: "object",
      properties: {
        invoiceIds: { type: "array", items: { type: "string" } },
        payers: { type: "array", items: { type: "string" } },
      },
      required: ["invoiceIds", "payers"],
    },
    async run({ invoiceIds, payers }) {
      if (!NETTING) throw new Error("No netting contract configured (set AEVUMPAY_V4 or AEVUMPAY_V2).");
      const [parties, nets, gross, netMoved] = await pub.readContract({
        address: NETTING, abi, functionName: "previewNet", args: [invoiceIds, payers],
      });
      const setHash = await pub.readContract({ address: NETTING, abi, functionName: "netSetHash", args: [invoiceIds, payers] });
      return { setHash, parties, nets: nets.map(String), gross: gross.toString(), netMoved: netMoved.toString() };
    },
  },
  {
    name: "aevum_settle_net_as_agent",
    description: "Settle a netting set as the registered agent (settleNetAsAgent). The agent owner's entries need no consent signature (agent rails apply, gross-counted); every other net debtor must supply {maxDebit, expiry, signature} over the setHash from aevum_preview_net, in parties order skipping the owner.",
    inputSchema: {
      type: "object",
      properties: {
        invoiceIds: { type: "array", items: { type: "string" } },
        payers: { type: "array", items: { type: "string" } },
        consents: {
          type: "array",
          items: {
            type: "object",
            properties: { maxDebit: { type: "string" }, expiry: { type: "number" }, signature: { type: "string" } },
            required: ["maxDebit", "expiry", "signature"],
          },
        },
      },
      required: ["invoiceIds", "payers"],
    },
    async run({ invoiceIds, payers, consents = [] }) {
      if (!NETTING) throw new Error("No netting contract configured (set AEVUMPAY_V4 or AEVUMPAY_V2).");
      if (!AGENT_ADDRESS || !isAddress(AGENT_ADDRESS)) throw new Error("AGENT_ADDRESS is not set.");
      const setHash = await pub.readContract({ address: NETTING, abi, functionName: "netSetHash", args: [invoiceIds, payers] });
      const consentArgs = consents.map((c) => ({ setHash, maxDebit: BigInt(c.maxDebit), expiry: BigInt(c.expiry) }));
      const signatures = consents.map((c) => c.signature);
      return send({
        address: NETTING, abi, functionName: "settleNetAsAgent",
        args: [invoiceIds, payers, AGENT_ADDRESS, consentArgs, signatures],
      });
    },
  },
  {
    name: "aevum_resolve_merchant_name",
    description: "Confirmation of Payee (AevumPayV4): resolve a merchant name through its confusable skeleton — lookalikes (0/O, 1/l, separators, case) map to the same skeleton, so a name can never impersonate another. Returns the merchant address, its live name, and any timelocked name change in flight. Use before paying a name you were given.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    async run({ name }) {
      if (!V4) throw new Error("AEVUMPAY_V4 is not set; name resolution needs the v4 contract.");
      const merchant = await pub.readContract({ address: V4, abi, functionName: "merchantOfSkeleton", args: [name] });
      if (merchant === "0x0000000000000000000000000000000000000000") return { name, registered: false };
      const liveName = await pub.readContract({ address: V4, abi, functionName: "nameOf", args: [merchant] });
      const [pendingName, executeAfter] = await pub.readContract({ address: V4, abi, functionName: "pendingNameChangeOf", args: [merchant] });
      return { name, registered: true, merchant, liveName, pendingNameChange: pendingName || null, pendingExecuteAfter: pendingName ? executeAfter.toString() : null };
    },
  },
  {
    name: "aevum_request_agent_payment",
    description: "Queue an agent payment for human approval (AevumPayV4). Use when a payment exceeds the agent's auto-approve limit (payAsAgent reverts ApprovalRequired): the request waits up to 24h for the owner to approve on the Approvals page; approval re-runs every rail before paying.",
    inputSchema: { type: "object", properties: { invoiceId: { type: "string" } }, required: ["invoiceId"] },
    async run({ invoiceId }) {
      if (!V4) throw new Error("AEVUMPAY_V4 is not set; the approval queue needs the v4 contract.");
      if (!AGENT_ADDRESS || !isAddress(AGENT_ADDRESS)) throw new Error("AGENT_ADDRESS is not set.");
      const sim = await pub.simulateContract({
        address: V4, abi, functionName: "requestAgentPayment", args: [invoiceId, AGENT_ADDRESS], account: account.address,
      });
      const tx = await send({ address: V4, abi, functionName: "requestAgentPayment", args: [invoiceId, AGENT_ADDRESS] });
      return { requestId: sim.result.toString(), ...tx };
    },
  },
  {
    name: "aevum_agent_identity",
    description: "Read an agent's ERC-8004 identity binding (AevumPayV4): the IdentityRegistry address and agentId the owner bound to this agent key, or nulls when unbound. Read-only.",
    inputSchema: { type: "object", properties: { agentAddress: { type: "string" } }, required: ["agentAddress"] },
    async run({ agentAddress }) {
      if (!V4) throw new Error("AEVUMPAY_V4 is not set; identity binding needs the v4 contract.");
      const [registry, identityId] = await pub.readContract({ address: V4, abi, functionName: "agentIdentityOf", args: [agentAddress] });
      return { agentAddress, registry, identityId: identityId.toString(), bound: registry !== "0x0000000000000000000000000000000000000000" };
    },
  },
];

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}
function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  try {
    if (method === "initialize") {
      reply(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "aevum-pay", version: "4.0.0" },
      });
    } else if (method === "notifications/initialized" || method === "notifications/cancelled") {
      // no response
    } else if (method === "ping") {
      reply(id, {});
    } else if (method === "tools/list") {
      reply(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    } else if (method === "tools/call") {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return replyError(id, -32602, `unknown tool ${params?.name}`);
      const out = await tool.run(params.arguments || {});
      reply(id, { content: [{ type: "text", text: json(out) }] });
    } else if (id !== undefined) {
      replyError(id, -32601, `method not found: ${method}`);
    }
  } catch (e) {
    if (id !== undefined) reply(id, { content: [{ type: "text", text: `Error: ${e.shortMessage || e.message}` }], isError: true });
  }
});
