import { isAddress, parseAbi, type Address } from "viem";

/**
 * AevumPayV4 + AevumSubscriptions — the v4 companions (human approval queue,
 * Confirmation-of-Payee name skeletons with timelocked changes, recurring
 * subscriptions, ERC-8004 agent-identity binding) on top of the v3 rails.
 * Override with NEXT_PUBLIC_AEVUMPAY_V4_AEVUM / NEXT_PUBLIC_AEVUM_SUBSCRIPTIONS_AEVUM;
 * fallbacks are the verified Aevum testnet deployments (blocks 4,907,796 / 4,907,800).
 */
const envV4 = process.env.NEXT_PUBLIC_AEVUMPAY_V4_AEVUM?.trim();
export const aevumPayV4Address: Address =
  envV4 && isAddress(envV4) ? (envV4 as Address) : "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";

const envSubs = process.env.NEXT_PUBLIC_AEVUM_SUBSCRIPTIONS_AEVUM?.trim();
export const aevumSubscriptionsAddress: Address =
  envSubs && isAddress(envSubs) ? (envSubs as Address) : "0x0b28340fb62882cd0724620d4440d20ed2e18ea7";

/** Blocks the v4 contracts were deployed at — event scans start here. */
export const aevumPayV4DeployBlock = 4_907_796n;
export const aevumSubscriptionsDeployBlock = 4_907_800n;

/** ERC-8004 IdentityRegistry on Aevum testnet (permissionless register). */
export const identityRegistryAddress: Address = "0x0F384d4AedD450614F258D209EFD81138a6F983f";

export const aevumPayV4Abi = parseAbi([
  "function nameOf(address merchant) view returns (string)",
  "function merchantOfSkeleton(string name) view returns (address)",
  "function pendingNameChangeOf(address merchant) view returns (string newName, uint64 executeAfter)",
  "function registerName(string name)",
  "function executeNameChange()",
  "function agentOf(address agentAddress) view returns ((address owner, address agentAddress, string name, uint256 spendLimit, uint256 spent, uint64 expiry, bool revoked, bool allowlistOnly, address parent, address guardian, uint8 depth, uint256 autoApproveLimit))",
  "function setAgentAutoApproveLimit(address agentAddress, uint256 limit)",
  "function requestAgentPayment(bytes32 invoiceId, address agentAddress) returns (uint256)",
  "function approveAgentPayment(uint256 requestId)",
  "function rejectAgentPayment(uint256 requestId)",
  "function cancelAgentPaymentRequest(uint256 requestId)",
  "function approvalRequestOf(uint256 requestId) view returns ((bytes32 invoiceId, address agent, address owner, uint64 expiresAt, uint8 status))",
  "function agentIdentityOf(address agentAddress) view returns (address registry, uint256 identityId)",
  "function setAgentIdentity(address agentAddress, address registry, uint256 identityId)",
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo, bytes32 pqAttestationHash))",
  "event AgentPaymentRequested(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent, uint256 amount, uint64 expiresAt)",
  "event AgentPaymentApproved(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent)",
  "event AgentPaymentRejected(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent)",
  "event AgentPaymentRequestCancelled(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent)",
  "event AgentIdentitySet(address indexed agent, address indexed identityRegistry, uint256 identityId)",
  "event NameChangeRequested(address indexed merchant, string newName, uint64 executeAfter)",
]);

export const aevumSubscriptionsAbi = parseAbi([
  "function createPlan(uint256 amount, uint64 intervalSeconds, string memo) returns (uint256)",
  "function deactivatePlan(uint256 planId)",
  "function subscribe(uint256 planId, uint32 maxPeriods) returns (uint256)",
  "function subscribeAsAgent(uint256 planId, address agentAddress, uint32 maxPeriods) returns (uint256)",
  "function collectSubscription(uint256 subId)",
  "function cancelSubscription(uint256 subId)",
  "function planOf(uint256 planId) view returns ((address merchant, uint256 amount, uint64 intervalSeconds, string memo, bool active))",
  "function subscriptionOf(uint256 subId) view returns ((uint256 planId, address subscriber, address agent, uint32 periodsPaid, uint32 maxPeriods, uint64 nextDueAt, bool active))",
  "event PlanCreated(uint256 indexed planId, address indexed merchant, uint256 amount, uint64 intervalSeconds)",
  "event PlanDeactivated(uint256 indexed planId)",
  "event Subscribed(uint256 indexed subId, uint256 indexed planId, address indexed subscriber, address agent)",
  "event SubscriptionCollected(uint256 indexed subId, bytes32 indexed invoiceId, uint32 period, uint256 amount)",
  "event SubscriptionCancelled(uint256 indexed subId)",
]);

export const identityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

/** Approval request lifecycle: 0 pending, 1 approved, 2 rejected, 3 cancelled; expiry is computed on read. */
export const approvalStatusLabel = ["Pending", "Approved", "Rejected", "Cancelled"] as const;
