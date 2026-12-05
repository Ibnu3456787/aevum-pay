#!/usr/bin/env node
/**
 * Deploy AevumPayV4 + AevumSubscriptions to QDay Aevum testnet (44005) and wire
 * them (setSubscriptionsContract). Simulates every step before broadcasting
 * legacy txs at 2,000,000 wei, then verifies bytecode, token() and wiring.
 * Compiler settings for V4 (must match for source verification):
 * solc 0.8.24, evmVersion shanghai, viaIR true, optimizer runs 1, bytecodeHash none.
 * Deployer key: ~/workspace/qday-aevum/keys/deployer.json (never printed).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, encodeDeployData, encodeFunctionData, keccak256, getContractAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HOME = process.env.HOME;
const RPC = "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const GAS_PRICE = 2_000_000n;
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });
const deployer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8")).data[0].private_key);
const buyer = privateKeyToAccount(JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key);

const v4Artifact = JSON.parse(readFileSync(new URL("../contracts/out/AevumPayV4.sol/AevumPayV4.json", import.meta.url), "utf8"));
const subsArtifact = JSON.parse(readFileSync(new URL("../contracts/out/AevumSubscriptions.sol/AevumSubscriptions.json", import.meta.url), "utf8"));

async function send(account, tx) {
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
  const raw = await account.signTransaction({ ...tx, nonce, gasPrice: GAS_PRICE, chainId: 44005, type: "legacy" });
  const hash = keccak256(raw);
  await pub.sendRawTransaction({ serializedTransaction: raw });
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 240000 });
  if (rc.status !== "success") throw new Error(`tx reverted: ${hash}`);
  return { hash, rc };
}

async function deploy(account, artifact, args, label) {
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
  const est = await pub.estimateGas({ account: account.address, data });
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
  const predicted = getContractAddress({ from: account.address, nonce: BigInt(nonce) });
  const existing = await pub.getCode({ address: predicted });
  if (existing && existing !== "0x") throw new Error(`${label}: predicted address already has code — aborting`);
  console.log(`${label}: simulate OK est=${est} predicted=${predicted}`);
  const { hash, rc } = await send(account, { data, gas: est * 2n });
  console.log(`${label}: deployed tx=${hash} block=${rc.blockNumber} gasUsed=${rc.gasUsed} address=${rc.contractAddress}`);
  return { address: rc.contractAddress, hash, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed) };
}

async function main() {
  const cid = await pub.getChainId();
  if (cid !== 44005) throw new Error(`wrong chain ${cid}`);

  const bal = await pub.getBalance({ address: deployer.address });
  console.log(`deployer ${deployer.address} balance=${bal} wei`);
  if (bal < 5_000_000_000_000_000n) {
    console.log("funding deployer 0.005 tQDAY from testnet-buyer…");
    const { hash } = await send(buyer, { to: deployer.address, value: 5_000_000_000_000_000n, gas: 60_000n });
    console.log(`funded: ${hash}`);
  }

  const v4 = await deploy(deployer, v4Artifact, [TUSD8], "AevumPayV4");
  const subs = await deploy(deployer, subsArtifact, [v4.address], "AevumSubscriptions");

  // Wire subscriptions (simulate first).
  const wireData = encodeFunctionData({ abi: v4Artifact.abi, functionName: "setSubscriptionsContract", args: [subs.address] });
  await pub.simulateContract({ address: v4.address, abi: v4Artifact.abi, functionName: "setSubscriptionsContract", args: [subs.address], account: deployer.address });
  const wireEst = await pub.estimateGas({ account: deployer.address, to: v4.address, data: wireData });
  const wire = await send(deployer, { to: v4.address, data: wireData, gas: wireEst * 2n });
  console.log(`wired: tx=${wire.hash} block=${wire.rc.blockNumber}`);

  const tok = await pub.readContract({ address: v4.address, abi: parseAbi(["function token() view returns (address)"]), functionName: "token" });
  const wired = await pub.readContract({ address: v4.address, abi: v4Artifact.abi, functionName: "subscriptionsContract" });
  const subsPay = await pub.readContract({ address: subs.address, abi: subsArtifact.abi, functionName: "pay" });
  if (tok.toLowerCase() !== TUSD8.toLowerCase()) throw new Error(`token() mismatch: ${tok}`);
  if (wired.toLowerCase() !== subs.address.toLowerCase()) throw new Error(`wiring mismatch: ${wired}`);
  if (subsPay.toLowerCase() !== v4.address.toLowerCase()) throw new Error(`subs.pay mismatch: ${subsPay}`);
  const code = await pub.getCode({ address: v4.address });
  console.log(`verified: V4 bytecode ${(code.length - 2) / 2} bytes, token()=${tok}, subscriptionsContract=${wired}`);

  const record = {
    network: "QDay Aevum Testnet",
    chainId: 44005,
    compiler: { solc: "0.8.24", evmVersion: "shanghai", viaIR: true, optimizerRuns: 1, bytecodeHash: "none" },
    aevumPayV4: v4,
    aevumSubscriptions: subs,
    wireTx: wire.hash,
    deployer: deployer.address,
    token: TUSD8,
  };
  writeFileSync(new URL("../tools/v4-deploy.json", import.meta.url), JSON.stringify(record, null, 2));
  console.log(`AEVUMPAY_V4=${v4.address}`);
  console.log(`AEVUM_SUBSCRIPTIONS=${subs.address}`);
  console.log("record -> tools/v4-deploy.json");
}

main().catch((e) => { console.error("DEPLOY FAILED:", e.shortMessage || e.message); process.exit(1); });
