#!/usr/bin/env node
/**
 * Deploy AevumPayV3 to QDay Aevum testnet (44005). Simulates first
 * (estimateGas on the deployment payload), broadcasts legacy tx at
 * 2,000,000 wei, then verifies bytecode + token() on-chain.
 * Deployer key: ~/workspace/qday-aevum/keys/deployer.json (never printed).
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, encodeDeployData, keccak256, getContractAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });
const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);

const artifact = JSON.parse(readFileSync(new URL("../contracts/out/AevumPayV3.sol/AevumPayV3.json", import.meta.url), "utf8"));
const abi = artifact.abi;
const bytecode = artifact.bytecode.object;

async function main() {
  const cid = await pub.getChainId();
  if (cid !== 44005) throw new Error(`wrong chain ${cid}`);
  const data = encodeDeployData({ abi, bytecode, args: [TUSD8] });
  const est = await pub.estimateGas({ account: deployer.address, data });
  const nonce = await pub.getTransactionCount({ address: deployer.address, blockTag: "pending" });
  const predicted = getContractAddress({ from: deployer.address, nonce: BigInt(nonce) });
  console.log(`simulate OK: deploy gas est=${est}, predicted address=${predicted}, nonce=${nonce}`);
  const existing = await pub.getCode({ address: predicted });
  if (existing && existing !== "0x") throw new Error("predicted address already has code — aborting");

  const raw = await deployer.signTransaction({ data, gas: est * 2n, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  await pub.sendRawTransaction({ serializedTransaction: raw });
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 240000 });
  if (rc.status !== "success") throw new Error(`deploy reverted: ${hash}`);
  console.log(`deployed tx=${hash} block=${rc.blockNumber} gasUsed=${rc.gasUsed} address=${rc.contractAddress}`);

  const code = await pub.getCode({ address: rc.contractAddress });
  if (!code || code === "0x") throw new Error("no bytecode at deployed address");
  const tok = await pub.readContract({ address: rc.contractAddress, abi: parseAbi(["function token() view returns (address)"]), functionName: "token" });
  if (tok.toLowerCase() !== TUSD8.toLowerCase()) throw new Error(`token() mismatch: ${tok}`);
  console.log(`verified: bytecode ${code.length / 2 - 1} bytes, token()=${tok}`);
  console.log(`AEVUMPAY_V3=${rc.contractAddress}`);
}

main().catch((e) => { console.error("DEPLOY FAILED:", e.shortMessage || e.message); process.exit(1); });
