import { defineChain, type Address, type Chain } from "viem";

/**
 * QDay Aevum testnet (chain 44005).
 *
 * Things that differ from Ethereum and will bite you:
 *  - EVM is Shanghai. Compile with evm_version = "shanghai" (no MCOPY / TSTORE / blobs).
 *  - eth_getLogs returns at most 1,000 blocks per call. Use `getLogsChunked`.
 *  - No WebSocket RPC. Poll over HTTPS.
 *  - Legacy (type 0) transactions are the safest choice for scripts; the SDK
 *    sends legacy transactions with a fixed gas price by default.
 *  - eth_estimateGas underestimates netting/batch calls badly; the SDK floors
 *    gas limits per function (only gasUsed is charged, so this costs nothing).
 */
export const aevumTestnet: Chain = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc-test.qday.info"] },
  },
  blockExplorers: {
    default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" },
  },
  contracts: {
    multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
  },
  testnet: true,
});

/** Default RPC endpoint for Aevum testnet. */
export const AEVUM_RPC_URL = "https://rpc-test.qday.info";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2), 6 decimals, EIP-2612 + EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** AevumPayV2 on Aevum testnet. */
export const AEVUM_PAY_V2_ADDRESS: Address = "0xea545EB6131951670C311D16B4E08BEf52D86575";

/** AevumPayV3 on Aevum testnet (batch creation, 128-invoice netting, sub-agent delegation, guardian kill-switch). */
export const AEVUM_PAY_V3_ADDRESS: Address = "0x72dd648737ded62a2bd101d4d4df9eb74319a3b4";

/** AevumPayV4 on Aevum testnet (approval queue, CoP skeletons, ERC-8004 binding; whole V3 surface). */
export const AEVUM_PAY_V4_ADDRESS: Address = "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";

/** AevumSubscriptions on Aevum testnet (recurring plans collected against AevumPayV4). */
export const AEVUM_SUBSCRIPTIONS_ADDRESS: Address = "0x0b28340fb62882cd0724620d4440d20ed2e18ea7";

/** ERC-8004 IdentityRegistry on Aevum testnet. */
export const ERC8004_IDENTITY_REGISTRY_ADDRESS: Address = "0x0F384d4AedD450614F258D209EFD81138a6F983f";

/** The AevumPay deployment the client targets by default: V4 (approval queue, CoP skeletons, subscriptions, ERC-8004 binding). V2/V3 stay selectable via { address } or { version }. */
export const AEVUM_PAY_ADDRESS: Address = AEVUM_PAY_V4_ADDRESS;

/**
 * EIP-712 domain of the AevumPay contract itself (netting consents).
 * Version-coupled: V3 will ship its own name/version pair.
 */
export const AEVUM_PAY_EIP712_DOMAIN = { name: "AevumPayV2", version: "1" } as const;

/** EIP-712 domain of AevumPayV3 (netting consents signed against the V3 deployment). */
export const AEVUM_PAY_V3_EIP712_DOMAIN = { name: "AevumPayV3", version: "1" } as const;

/** EIP-712 domain of AevumPayV4 (netting consents signed against the V4 deployment). */
export const AEVUM_PAY_V4_EIP712_DOMAIN = { name: "AevumPayV4", version: "1" } as const;

/** EIP-712 domain of tUSD8 (EIP-3009 authorizations). */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

/** Largest block range a single eth_getLogs call may cover on Aevum. */
export const MAX_LOG_RANGE = 1000n;

export const links = {
  explorer: "https://explorer-test.qday.info",
  faucetWeb: "https://faucet.qday.info/en",
  docs: "https://community.qday.io/guide/",
} as const;

export function txUrl(hash: string): string {
  return `${links.explorer}/tx/${hash}`;
}

export function addressUrl(address: string): string {
  return `${links.explorer}/address/${address}`;
}
