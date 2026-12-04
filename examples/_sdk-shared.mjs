/**
 * Shared setup for the @aevum-pay/sdk examples (merchant / agent / netting).
 *
 * Testnet only (QDay Aevum 44005). Actor keys are throwaways persisted at
 * ~/workspace/qday-aevum/keys/sdk-examples.json (mode 600, outside the repo,
 * never printed) so reruns top up instead of stranding funds. Funding comes
 * from the existing testnet-buyer key; every transfer is simulated before it
 * is broadcast and amounts are tiny (≤0.01 tUSD8 per actor).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AEVUM_PAY_ADDRESS,
  TUSD8_ADDRESS,
  aevumTestnet,
  createAevumPayClient,
  erc20Abi,
  formatTusd8,
  txUrl,
  tusd8,
} from "@aevum-pay/sdk";

const HOME = process.env.HOME;
const KEYS_PATH = `${HOME}/workspace/qday-aevum/keys/sdk-examples.json`;
const FUNDER_PATH = `${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`;

export const ACTORS = ["merchant", "customer", "owner", "agent", "partyA", "partyB", "partyC", "partyD"];
/** tUSD8 top-up targets per actor (base units via tusd8). Merchant/agent need none. */
const TUSD8_TARGETS = {
  customer: tusd8("0.01"),
  owner: tusd8("0.01"),
  partyA: tusd8("0.01"),
  partyB: tusd8("0.01"),
  partyC: tusd8("0.01"),
  partyD: tusd8("0.01"),
};
const GAS_TARGET = parseEther("0.001"); // ~250 txs at Aevum testnet prices

export function loadActors() {
  let keys;
  if (existsSync(KEYS_PATH)) {
    keys = JSON.parse(readFileSync(KEYS_PATH, "utf8"));
  } else {
    keys = Object.fromEntries(ACTORS.map((name) => [name, generatePrivateKey()]));
    writeFileSync(KEYS_PATH, JSON.stringify(keys, null, 2), { mode: 0o600 });
    console.log(`generated throwaway actor keys -> ${KEYS_PATH} (mode 600)`);
  }
  const accounts = {};
  for (const name of ACTORS) accounts[name] = privateKeyToAccount(keys[name]);
  return accounts;
}

const publicClient = createPublicClient({ chain: aevumTestnet, transport: http() });
export { publicClient };

/** SDK client signed as `account`. */
export function clientFor(account) {
  return createAevumPayClient({ account, publicClient });
}

async function sendSimulated(account, call) {
  await publicClient.simulateContract({ ...call, account: account.address });
  const wallet = createWalletClient({ account, chain: aevumTestnet, transport: http() });
  const estimate = await publicClient.estimateGas({ ...call, account: account.address });
  const hash = await wallet.writeContract({
    ...call,
    type: "legacy",
    gas: estimate * 2n > 200_000n ? estimate * 2n : 200_000n,
    gasPrice: 2_000_000n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`funding tx reverted: ${hash}`);
  return hash;
}

/** Top up every actor's gas + tUSD8 from the testnet-buyer key (idempotent). */
export async function fundActors(accounts) {
  const funder = privateKeyToAccount(JSON.parse(readFileSync(FUNDER_PATH, "utf8")).private_key);
  const funderWallet = createWalletClient({ account: funder, chain: aevumTestnet, transport: http() });
  const reader = createAevumPayClient({ publicClient });
  console.log(`funder ${funder.address}: ${formatTusd8(await reader.tokenBalance(funder.address))} tUSD8`);
  for (const name of ACTORS) {
    const account = accounts[name];
    const gas = await publicClient.getBalance({ address: account.address });
    if (gas < GAS_TARGET) {
      const hash = await funderWallet.sendTransaction({
        to: account.address,
        value: GAS_TARGET - gas,
        type: "legacy",
        gas: 60_000n,
        gasPrice: 2_000_000n,
      });
      await publicClient.waitForTransactionReceipt({ hash });
      console.log(`  funded ${name} gas: ${txUrl(hash)}`);
    }
    const target = TUSD8_TARGETS[name];
    if (target) {
      const balance = await reader.tokenBalance(account.address);
      if (balance < target) {
        const hash = await sendSimulated(funder, {
          address: TUSD8_ADDRESS,
          abi: erc20Abi,
          functionName: "transfer",
          args: [account.address, target - balance],
        });
        console.log(`  funded ${name} tUSD8 -> ${formatTusd8(target)}: ${txUrl(hash)}`);
      }
    }
  }
}

export function check(condition, message) {
  if (!condition) throw new Error(`CHECK FAILED: ${message}`);
  console.log(`  ✓ ${message}`);
}

export function step(title) {
  console.log(`\n== ${title} ==`);
}

export function printResult(obj) {
  console.log(`\nRESULT ${JSON.stringify(obj)}`);
}

export { AEVUM_PAY_ADDRESS, formatTusd8, txUrl, tusd8 };
