import { isAddress, parseAbi, type Address } from "viem";

/**
 * AevumPayV2 — the v2 companion contract (multilateral netting, batch pays,
 * agent payee allowlists, merchant names, PQ attestation anchors).
 * Override the address with NEXT_PUBLIC_AEVUMPAY_V2_AEVUM; the fallback is the
 * verified Aevum testnet deployment (block 4,735,259).
 */
const envAddr = process.env.NEXT_PUBLIC_AEVUMPAY_V2_AEVUM?.trim();
export const aevumPayV2Address: Address =
  envAddr && isAddress(envAddr) ? (envAddr as Address) : "0xea545EB6131951670C311D16B4E08BEf52D86575";

/** Block the v2 contract was deployed at — event scans start here. */
export const aevumPayV2DeployBlock = 4_735_259n;

export const aevumPayV2Abi = parseAbi([
  "function previewNet(bytes32[] invoiceIds, address[] payers) view returns (address[] parties, int256[] nets, uint256 gross, uint256 netMoved)",
  "function netSetHash(bytes32[] invoiceIds, address[] payers) view returns (bytes32)",
  "function settleNet(bytes32[] invoiceIds, address[] payers, (bytes32 setHash, uint256 maxDebit, uint256 expiry)[] consents, bytes[] signatures)",
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo, bytes32 pqAttestationHash))",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function nameOf(address merchant) view returns (string)",
  "event InvoiceCreated(bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo)",
  "event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)",
]);

export const erc20Abi = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
]);

/** EIP-712 consent a net debtor signs to authorize a netting set. */
export const netConsentTypes = {
  NetConsent: [
    { name: "setHash", type: "bytes32" },
    { name: "maxDebit", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const;
