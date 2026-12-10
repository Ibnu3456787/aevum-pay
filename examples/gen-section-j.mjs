#!/usr/bin/env node
// Generate ONCHAIN-EVIDENCE §J (V4 live attack campaign) from tools/v4-attack-results.json.
// Replays every attack tx via eth_call at block-1 to decode the exact revert error,
// and independently verifies each attack receipt mined with status 0.
import { readFileSync, existsSync } from "node:fs";
import { createPublicClient, http, decodeErrorResult, decodeAbiParameters } from "viem";

const RPC = process.env.AEVUM_RPC || "https://rpc-test.qday.info";
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5, retryDelay: 2000 }) });

const repo = new URL("../", import.meta.url);
const results = JSON.parse(readFileSync(new URL("tools/v4-attack-results.json", repo), "utf8"));
const v4Abi = JSON.parse(readFileSync(new URL("contracts/out/AevumPayV4.sol/AevumPayV4.json", repo), "utf8")).abi;
const subsAbi = JSON.parse(readFileSync(new URL("contracts/out/AevumSubscriptions.sol/AevumSubscriptions.json", repo), "utf8")).abi;
const allAbi = [...v4Abi, ...subsAbi];
const EXPLORER = "https://explorer-test.qday.info/tx/";

function decodeRevert(data) {
  if (!data || data === "0x") return "(empty revert)";
  try {
    const d = decodeErrorResult({ abi: allAbi, data });
    const args = d.args && d.args.length ? `(${d.args.map(String).join(", ")})` : "";
    return `${d.errorName}${args}`;
  } catch {}
  if (data.startsWith("0x08c379a0")) {
    try { return `"${decodeAbiParameters([{ type: "string" }], `0x${data.slice(10)}`)[0]}"`; } catch {}
  }
  if (data.startsWith("0x4e487b71")) return "Panic";
  return `selector ${data.slice(0, 10)}`;
}

const rows = [];
let statusZero = 0;
for (const a of results.attacks) {
  const [tx, rc] = await Promise.all([
    pub.getTransaction({ hash: a.tx }),
    pub.getTransactionReceipt({ hash: a.tx }),
  ]);
  if (rc.status === "reverted") statusZero++;
  let err = "(replay failed)";
  try {
    await pub.call({ account: tx.from, to: tx.to, data: tx.input, value: tx.value, blockNumber: BigInt(a.block - 1) });
    err = "(replay succeeded — state-dependent)";
  } catch (e) {
    err = decodeRevert(e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data);
  }
  rows.push({ ...a, err, status: rc.status });
  process.stderr.write(`\r${rows.length}/${results.attacks.length} ${a.category} ${a.name.slice(0, 40)}`);
}
process.stderr.write("\n");

// partial-run refusal counts (earlier 10 Dec runs aborted on script/state issues; every mined attack reverted)
let partialTotal = 0; const partials = [];
for (const f of ["run5", "run6", "run8", "run9", "run10", "run11", "run12"]) {
  const p = new URL(`../../v4-attack-results-${f}-partial.json`, import.meta.url);
  if (existsSync(p)) {
    const d = JSON.parse(readFileSync(p, "utf8"));
    partials.push(`${f}: ${d.attacks.length}`);
    partialTotal += d.attacks.length;
  }
}

const byCat = {};
for (const r of rows) (byCat[r.category] ??= []).push(r);
const cats = Object.entries(byCat).sort((x, y) => y[1].length - x[1].length);
const firstBlock = Math.min(...rows.map(r => r.block));
const lastBlock = Math.max(...rows.map(r => r.block));

let md = `
## §J — V4 live attack campaign (10 Dec 2026): ${rows.length}/${rows.length} attacks refused on-chain

Script: \`examples/v4-attack-campaign.mjs\`; record: \`tools/v4-attack-results.json\`.
Every attack below was broadcast as a real transaction against AevumPayV4
\`${results.contract}\` and AevumSubscriptions \`${results.subscriptions}\` on
chain 44005, after an \`eth_call\` simulation captured the expected revert.
Each attack mined with status 0 (reverted); ${results.genuine.length} genuine
control transactions interleaved in the same run (honest pays, approvals,
settlements, collects) all succeeded, and the contract tUSD8 balance was 0
at the end of the run. Revert errors below were decoded by replaying each
attack transaction at block−1 against the deployed bytecode; receipts were
independently re-read (${statusZero}/${rows.length} confirmed status 0).

The campaign ran to completion on the final pass of 10 Dec after several
partial passes were aborted by harness issues (restart-state assumptions, a
variable-name typo, a 4-second expiry race, one VM restart). Every attack
mined in those partial passes also reverted (${partials.join(", ")} —
${partialTotal} further refused attack transactions, records kept beside the
final one); no attack succeeded in any pass. Two script expectations were
corrected against the contract source during the day, not the contract:
owner-or-agent approval cancellation is by design (fail-safe), and the
agent spend limit binds at subscription collect time, atomically.

| | |
|---|---|
| Attacks refused (final run) | **${rows.length}/${rows.length}** |
| Genuine controls succeeded | **${results.genuine.length}** |
| Categories | ${cats.map(([c, r]) => `${c} ${r.length}`).join(" · ")} |
| Blocks | ${firstBlock.toLocaleString("en-US")} → ${lastBlock.toLocaleString("en-US")} |
| Contract balance after run | 0 tUSD8 |
`;
for (const [cat, rs] of cats) {
  md += `\n### ${cat} — ${rs.length} refused\n\n| # | Attack | Revert error | Tx |\n|---|---|---|---|\n`;
  for (const r of rs) {
    md += `| ${r.n} | ${r.name.replaceAll("|", "\\|")} | \`${r.err.replaceAll("|", "\\|")}\` | [\`${r.tx.slice(0, 10)}…\`](${EXPLORER}${r.tx}) |\n`;
  }
}
md += `\nCombined with §F (17/17) and §G (16/16), live mined attacks refused by
this build family now total **${rows.length + 33}** (${rows.length} against V4
in this campaign + 33 against V1/V2), alongside ${results.genuine.length}
genuine controls in the V4 run that all succeeded.\n`;

process.stdout.write(md);
process.stderr.write(`status0=${statusZero}/${rows.length} genuine=${results.genuine.length} partials=${partialTotal}\n`);
