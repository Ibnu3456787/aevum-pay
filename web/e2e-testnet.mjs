// E2E for Aevum Pay on the REAL Aevum testnet (chain 44005) + real tUSD8.
// Fills ONCHAIN-EVIDENCE.md Part C. Testnet only — no real funds involved.
//
// Phases (run in order):
//   PHASE=setup  — generate fresh relayer + buyer wallets, write the relayer key
//                  into web/.env.local (gitignored, server-only), fund relayer
//                  with 0.1 tQDAY and buyer with 0.05 tQDAY + 2 tUSD8 from the
//                  deployer. Every broadcast is simulated first.
//   PHASE=direct — create 6 invoices; standard pay; register agent + payAsAgent;
//                  refund; cancel. (No relayer needed.)
//   PHASE=relay  — gasless human pay + gasless agent pay via the prod /api/relay
//                  (requires the prod server restarted AFTER PHASE=setup so it
//                  picks up RELAYER_PRIVATE_KEY).
//   PHASE=all    — setup + direct (stops before relay; restart prod, then run
//                  PHASE=relay separately).
//
// Keys: deployer key is read from ~/workspace/qday-aevum/keys/deployer.json
// (never printed). Buyer key is saved to the same keys/ dir, mode 600.
// Only addresses + tx hashes are printed or written to evidence files.
import { readFileSync, writeFileSync, chmodSync, existsSync, appendFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, parseEther, parseEventLogs, formatUnits } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const RPC = "https://rpc-test.qday.info";
const RELAY = process.env.E2E_RELAY ?? "http://127.0.0.1:3001/api/relay";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483"; // real tUSD8
const PAY = "0x711DAF19FE981C46Ca05CaA8cDaea43136e17C13"; // AevumPay
const EXPLORER = "https://explorer-test.qday.info/tx/";
const PHASE = process.env.PHASE ?? "all";
const HOME = process.env.HOME;
const STATE_PATH = new URL("./e2e-testnet-state.json", import.meta.url).pathname;
const EVIDENCE_PATH = new URL("./e2e-testnet-evidence.json", import.meta.url).pathname;
const ENV_PATH = new URL("./.env.local", import.meta.url).pathname;

const ART = new URL("../contracts/out/", import.meta.url).pathname;
const payArt = JSON.parse(readFileSync(`${ART}AevumPay.sol/AevumPay.json`, "utf8"));
const PAY_ABI = payArt.abi;
const ERC20_ABI = [
  { name: "transfer", type: "function", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { name: "approve", type: "function", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
];

const chain = { id: 44005, name: "Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const transport = http(RPC, { timeout: 60_000 });
const publicClient = createPublicClient({ chain, transport });

const deployerJson = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/deployer.json`, "utf8"));
const DEPLOYER_KEY = deployerJson.data[0].private_key;
const deployer = privateKeyToAccount(DEPLOYER_KEY);
const deployerClient = createWalletClient({ account: deployer, chain, transport });

const evidence = existsSync(EVIDENCE_PATH) ? JSON.parse(readFileSync(EVIDENCE_PATH, "utf8")) : [];
const state = existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : {};
function saveState() { writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); }
function saveEvidence() { writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2)); }
function record(flow, hash, receipt, note = "") {
  const row = { flow, tx: hash, gasUsed: receipt.gasUsed.toString(), block: receipt.blockNumber.toString(), explorer: EXPLORER + hash, ...(note ? { note } : {}) };
  evidence.push(row); saveEvidence();
  console.log(`  ✓ ${flow}\n    tx=${hash}\n    gas=${receipt.gasUsed} block=${receipt.blockNumber} ${EXPLORER}${hash}`);
  return row;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let gasPrice;
async function gasLimitFor(args, min = 300_000n) {
  // NOTE (30 Nov): the Aevum RPC's eth_estimateGas UNDERESTIMATES some calls
  // (pay: 53,000 estimated vs 105,744 actually used), and viem's default
  // send path failed on the buyer pay with "total cost exceeds balance".
  // Always send with an explicit, padded gas limit instead.
  const est = await publicClient.estimateGas({ account: args.account ?? deployer, ...args }).catch(() => 0n);
  const padded = est * 2n + 50_000n;
  return padded > min ? padded : min;
}
async function sendSimulated(label, client, tx) {
  // Simulate first (eth_call), then broadcast. Throws before any broadcast on revert.
  await publicClient.call({ account: client.account, ...tx });
  console.log(`  … ${label} (simulated OK, sending)`);
  const hash = await client.sendTransaction({ ...tx, gas: 100_000n, gasPrice, type: "legacy" });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${label}: tx reverted ${hash}`);
  return { hash, receipt };
}
async function writeSimulated(label, client, args) {
  // NOTE (30 Nov): passing gasPrice into simulateContract makes the Aevum
  // RPC reject the simulation ("total cost exceeds balance") — the node
  // validates gasLimit*gasPrice against the balance with a huge default gas
  // limit. Simulate WITHOUT gasPrice; set gasPrice + explicit gas only on
  // the real broadcast.
  const sim = await publicClient.simulateContract({ account: client.account, ...args });
  const gas = await gasLimitFor({ account: client.account, ...args });
  console.log(`  … ${label} (simulated OK, gas limit ${gas}, sending)`);
  const hash = await client.writeContract({ ...args, gas, gasPrice, type: "legacy" });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${label}: tx reverted ${hash}`);
  return { hash, receipt };
}
async function signEip3009(signer, from, value, invoiceId) {
  const nonce = await publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "authorizationNonce", args: [invoiceId] });
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 600);
  const signature = await signer.signTypedData({
    domain: { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: TOKEN },
    types: { ReceiveWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" } ] },
    primaryType: "ReceiveWithAuthorization",
    message: { from, to: PAY, value, validAfter, validBefore, nonce },
  });
  return { signature, validAfter, validBefore };
}
async function relay(body) {
  const res = await fetch(RELAY, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, ...data };
}
async function createInvoice(client, amount, memo) {
  const { hash, receipt } = await writeSimulated(`create invoice "${memo}"`, client, { address: PAY, abi: PAY_ABI, functionName: "createInvoice", args: [amount, memo, 0n] });
  const [log] = parseEventLogs({ abi: PAY_ABI, logs: receipt.logs, eventName: "InvoiceCreated" });
  record(`create invoice — ${memo}`, hash, receipt, `invoiceId=${log.args.invoiceId}`);
  return log.args.invoiceId;
}
const invoiceOf = (id) => publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "invoiceOf", args: [id] });
const statusOf = (id) => publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "statusOf", args: [id] });
const STATUS = ["Open", "Paid", "Refunded", "Cancelled", "Expired"];
async function backfill(flow, hash, note = "") {
  if (evidence.some((r) => r.flow === flow)) return;
  const rc = await publicClient.getTransactionReceipt({ hash });
  record(flow, hash, rc, note);
}

async function main() {
  gasPrice = await publicClient.getGasPrice();
  console.log(`chain 44005 head=${await publicClient.getBlockNumber()} gasPrice=${formatUnits(gasPrice, 9)} gwei`);
  console.log(`deployer=${deployer.address} tQDAY=${formatUnits(await publicClient.getBalance({ address: deployer.address }), 18)} tUSD8=${formatUnits(await publicClient.readContract({ address: TOKEN, abi: ERC20_ABI, functionName: "balanceOf", args: [deployer.address] }), 6)}`);

  // ---------------- PHASE: setup ----------------
  if (PHASE === "setup" || PHASE === "all") {
    if (!state.relayer) {
      const relayerKey = generatePrivateKey();
      const relayer = privateKeyToAccount(relayerKey);
      const buyerKey = generatePrivateKey();
      const buyer = privateKeyToAccount(buyerKey);
      state.relayer = { address: relayer.address };
      state.buyer = { address: buyer.address };
      // Relayer key -> web/.env.local (gitignored, server-only). Buyer key -> keys/ dir, mode 600.
      const envNow = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
      if (!/^RELAYER_PRIVATE_KEY=/m.test(envNow)) appendFileSync(ENV_PATH, `\n# Testnet relayer (fresh wallet, funded 0.1 tQDAY 30 Nov 2026; server-only).\nRELAYER_PRIVATE_KEY=${relayerKey}\n`);
      const buyerPath = `${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`;
      writeFileSync(buyerPath, JSON.stringify({ address: buyer.address, private_key: buyerKey }, null, 2));
      chmodSync(buyerPath, 0o600);
      saveState();
      console.log(`fresh relayer=${relayer.address}\nfresh buyer=${buyer.address}`);
    } else {
      console.log(`reusing relayer=${state.relayer.address} buyer=${state.buyer.address}`);
    }
    const buyerKey = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key;
    const buyer = privateKeyToAccount(buyerKey);
    const buyerClient = createWalletClient({ account: buyer, chain, transport });

    // Fund: relayer 0.1 tQDAY (cap in the brief: max 0.2), buyer 0.05 tQDAY + 2 tUSD8.
    const relayerBal = await publicClient.getBalance({ address: state.relayer.address });
    if (relayerBal < parseEther("0.09")) {
      const { hash, receipt } = await sendSimulated("fund relayer 0.1 tQDAY", deployerClient, { to: state.relayer.address, value: parseEther("0.1") });
      record("fund relayer (0.1 tQDAY from deployer)", hash, receipt);
    } else console.log(`  relayer already funded (${formatUnits(relayerBal, 18)} tQDAY) — skipping`);
    const buyerBal = await publicClient.getBalance({ address: buyer.address });
    if (buyerBal < parseEther("0.04")) {
      const { hash, receipt } = await sendSimulated("fund buyer 0.05 tQDAY", deployerClient, { to: buyer.address, value: parseEther("0.05") });
      record("fund buyer gas (0.05 tQDAY from deployer)", hash, receipt);
    } else console.log(`  buyer already funded (${formatUnits(buyerBal, 18)} tQDAY) — skipping`);
    const buyerTok = await publicClient.readContract({ address: TOKEN, abi: ERC20_ABI, functionName: "balanceOf", args: [buyer.address] });
    if (buyerTok < parseUnits("1.5", 6)) {
      const { hash, receipt } = await writeSimulated("transfer 2 tUSD8 to buyer", deployerClient, { address: TOKEN, abi: ERC20_ABI, functionName: "transfer", args: [buyer.address, parseUnits("2", 6)] });
      record("fund buyer (2 tUSD8 from deployer)", hash, receipt);
    } else console.log(`  buyer already holds ${formatUnits(buyerTok, 6)} tUSD8 — skipping`);
    console.log(`balances after setup: relayer=${formatUnits(await publicClient.getBalance({ address: state.relayer.address }), 18)} tQDAY, buyer=${formatUnits(await publicClient.getBalance({ address: buyer.address }), 18)} tQDAY + ${formatUnits(await publicClient.readContract({ address: TOKEN, abi: ERC20_ABI, functionName: "balanceOf", args: [buyer.address] }), 6)} tUSD8`);
  }

  const buyerKey = JSON.parse(readFileSync(`${HOME}/workspace/qday-aevum/keys/testnet-buyer.json`, "utf8")).private_key;
  const buyer = privateKeyToAccount(buyerKey);
  const buyerClient = createWalletClient({ account: buyer, chain, transport });
  const amt = (x) => parseUnits(x, 6);

  // ---------------- PHASE: direct (resumable — checks on-chain status first) ----------------
  if (PHASE === "direct" || PHASE === "all") {
    state.invoices = state.invoices ?? {};
    // (1) standard pay — 0.5 tUSD8
    let inv1 = state.invoices.standard;
    if (inv1 && Number(await statusOf(inv1)) === 1) {
      console.log(`  standard invoice ${inv1.slice(0, 18)}… already Paid — skipping`);
      await backfill("standard pay (testnet)", "0x1ba8e12dad26c0fef6f40eb31f503fbe952b8a7056bf8a79a85f862cc1d96900", `invoice=${inv1}`);
    } else {
      if (!inv1) { inv1 = await createInvoice(deployerClient, amt("0.5"), "Demo — standard pay"); state.invoices.standard = inv1; saveState(); }
      const { hash, receipt } = await writeSimulated("buyer approve 0.5 tUSD8", buyerClient, { address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [PAY, amt("0.5")] });
      record("approve (standard pay)", hash, receipt);
      const s = await writeSimulated("buyer pay (standard)", buyerClient, { address: PAY, abi: PAY_ABI, functionName: "pay", args: [inv1, amt("0.5")] });
      record("standard pay (testnet)", s.hash, s.receipt, `invoice=${inv1}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv1))]}`);
    }
    // (2) register agent + payAsAgent — 0.5 tUSD8, spendLimit 1 tUSD8, expiry +7d
    let inv3 = state.invoices.agent;
    if (inv3 && Number(await statusOf(inv3)) === 1) {
      console.log(`  agent invoice ${inv3.slice(0, 18)}… already Paid — skipping`);
      await backfill("agent pay (payAsAgent, testnet)", "0x9a65368344c3bf4551d2cb3da9e7a765fc9d795eca7c146e3924de187387b6b5", `invoice=${inv3}`);
    } else {
      if (!inv3) { inv3 = await createInvoice(deployerClient, amt("0.5"), "Demo — agent pay"); state.invoices.agent = inv3; saveState(); }
      const agentInfo = await publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "agentOf", args: [buyer.address] });
      if (agentInfo.owner === "0x0000000000000000000000000000000000000000") {
        const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
        const r = await writeSimulated("register agent (buyer wallet, limit 1 tUSD8)", deployerClient, { address: PAY, abi: PAY_ABI, functionName: "registerAgent", args: ["demo-agent", buyer.address, amt("1"), expiry] });
        record("register agent (testnet)", r.hash, r.receipt, `agent=${buyer.address} spendLimit=1 tUSD8`);
      } else console.log(`  agent already registered (owner=${agentInfo.owner.slice(0, 10)}…) — skipping register`);
      const a = await writeSimulated("deployer approve 1 tUSD8 for agent spend", deployerClient, { address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [PAY, amt("1")] });
      record("approve (agent spend)", a.hash, a.receipt);
      const p = await writeSimulated("agent payAsAgent", buyerClient, { address: PAY, abi: PAY_ABI, functionName: "payAsAgent", args: [inv3, buyer.address] });
      record("agent pay (payAsAgent, testnet)", p.hash, p.receipt, `invoice=${inv3}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv3))]} spent=${formatUnits(await publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "spentOf", args: [buyer.address] }), 6)} tUSD8`);
    }
    // (3) refund — 0.5 tUSD8: buyer pays, deployer refunds
    let inv5 = state.invoices.refund;
    const st5 = inv5 ? Number(await statusOf(inv5)) : -1;
    if (inv5 && st5 === 2) {
      console.log(`  refund invoice ${inv5.slice(0, 18)}… already Refunded — skipping`);
    } else {
      if (!inv5) { inv5 = await createInvoice(deployerClient, amt("0.5"), "Demo — refund"); state.invoices.refund = inv5; saveState(); }
      if (Number(await statusOf(inv5)) === 0) {
        const { hash, receipt } = await writeSimulated("buyer approve 0.5 tUSD8 (refund demo)", buyerClient, { address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [PAY, amt("0.5")] });
        record("approve (refund demo)", hash, receipt);
        const p = await writeSimulated("buyer pay (refund demo)", buyerClient, { address: PAY, abi: PAY_ABI, functionName: "pay", args: [inv5, amt("0.5")] });
        record("standard pay (refund demo)", p.hash, p.receipt, `invoice=${inv5}`);
      }
      const a = await writeSimulated("deployer approve 0.5 tUSD8 for refund", deployerClient, { address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [PAY, amt("0.5")] });
      record("approve (refund)", a.hash, a.receipt);
      const rf = await writeSimulated("deployer refund", deployerClient, { address: PAY, abi: PAY_ABI, functionName: "refund", args: [inv5] });
      record("refund (testnet)", rf.hash, rf.receipt, `invoice=${inv5}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv5))]}`);
    }
    // (4) cancel — 0.5 tUSD8
    let inv6 = state.invoices.cancel;
    if (inv6 && Number(await statusOf(inv6)) === 3) {
      console.log(`  cancel invoice ${inv6.slice(0, 18)}… already Cancelled — skipping`);
    } else {
      if (!inv6) { inv6 = await createInvoice(deployerClient, amt("0.5"), "Demo — cancel"); state.invoices.cancel = inv6; saveState(); }
      const c = await writeSimulated("deployer cancel invoice", deployerClient, { address: PAY, abi: PAY_ABI, functionName: "cancelInvoice", args: [inv6] });
      record("cancel invoice (testnet)", c.hash, c.receipt, `invoice=${inv6}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv6))]}`);
    }
  }

  // ---------------- PHASE: relay ----------------
  if (PHASE === "relay") {
    state.invoices = state.invoices ?? {};
    // Relay availability check first.
    const avail = await fetch(`${RELAY}?chainId=44005`).then((r) => r.json());
    console.log(`relay GET chainId=44005: enabled=${avail.enabled} relayer=${avail.relayer}`);
    if (!avail.enabled) throw new Error("relay NOT enabled on 44005 — restart the prod server after PHASE=setup wrote RELAYER_PRIVATE_KEY");
    if (avail.relayer.toLowerCase() !== state.relayer.address.toLowerCase()) throw new Error(`relay relayer ${avail.relayer} != funded relayer ${state.relayer.address}`);
    // (5) gasless human pay — 0.5 tUSD8
    let inv2 = state.invoices.gasless;
    if (inv2 && Number(await statusOf(inv2)) === 1) {
      console.log(`  gasless invoice ${inv2.slice(0, 18)}… already Paid — skipping`);
    } else {
      if (!inv2) { inv2 = await createInvoice(deployerClient, amt("0.5"), "Demo — gasless pay"); state.invoices.gasless = inv2; saveState(); }
      const { signature, validAfter, validBefore } = await signEip3009(buyerClient, buyer.address, amt("0.5"), inv2);
      const r = await relay({ chainId: 44005, kind: "human", invoiceId: inv2, from: buyer.address, amount: amt("0.5").toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
      if (!r.ok || !r.hash) throw new Error(`relay human failed: ${JSON.stringify(r)}`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash: r.hash, timeout: 180_000 });
      record("gasless pay via relayer (testnet)", r.hash, receipt, `invoice=${inv2} relayer=${state.relayer.address}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv2))]}`);
    }
    // (6) gasless agent pay — 0.5 tUSD8, owner (deployer) signs
    let inv4 = state.invoices.agentGasless;
    if (inv4 && Number(await statusOf(inv4)) === 1) {
      console.log(`  agent-gasless invoice ${inv4.slice(0, 18)}… already Paid — skipping`);
    } else {
      if (!inv4) { inv4 = await createInvoice(deployerClient, amt("0.5"), "Demo — agent gasless"); state.invoices.agentGasless = inv4; saveState(); }
      const { signature, validAfter, validBefore } = await signEip3009(deployerClient, deployer.address, amt("0.5"), inv4);
      const r = await relay({ chainId: 44005, kind: "agent", invoiceId: inv4, agentAddress: buyer.address, from: deployer.address, amount: amt("0.5").toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature });
      if (!r.ok || !r.hash) throw new Error(`relay agent failed: ${JSON.stringify(r)}`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash: r.hash, timeout: 180_000 });
      record("agent gasless via relayer (testnet)", r.hash, receipt, `invoice=${inv4} relayer=${state.relayer.address}`);
      console.log(`  status now: ${STATUS[Number(await statusOf(inv4))]} spent=${formatUnits(await publicClient.readContract({ address: PAY, abi: PAY_ABI, functionName: "spentOf", args: [buyer.address] }), 6)} tUSD8`);
    }
  }

  console.log(`\nDONE phase=${PHASE}. Evidence rows: ${evidence.length} (see e2e-testnet-evidence.json)`);
  console.log(`final balances: deployer=${formatUnits(await publicClient.getBalance({ address: deployer.address }), 18)} tQDAY + ${formatUnits(await publicClient.readContract({ address: TOKEN, abi: ERC20_ABI, functionName: "balanceOf", args: [deployer.address] }), 6)} tUSD8; relayer=${formatUnits(await publicClient.getBalance({ address: state.relayer.address }), 18)} tQDAY; buyer=${formatUnits(await publicClient.readContract({ address: TOKEN, abi: ERC20_ABI, functionName: "balanceOf", args: [buyer.address] }), 6)} tUSD8`);
}

main().catch((e) => { console.error("FAILED:", e?.shortMessage ?? e?.message ?? e); process.exit(1); });
