import { createPublicClient, http, parseAbi, formatUnits } from "viem";
const RPC = "https://rpc-test.qday.info";
const V2 = "0xea545EB6131951670C311D16B4E08BEf52D86575";
const chain = { id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 60000, retryCount: 5 }) });
const abi = parseAbi(["event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount)"]);
const head = await pub.getBlockNumber();
let settlements = 0, payments = 0n, gross = 0n, moved = 0n;
const CHUNK = 1000n;
for (let from = 4735259n; from <= head; from += CHUNK) {
  const to = from + CHUNK - 1n > head ? head : from + CHUNK - 1n;
  const logs = await pub.getLogs({ address: V2, event: abi[0], fromBlock: from, toBlock: to });
  for (const l of logs) { settlements++; payments += l.args.invoiceCount; gross += l.args.gross; moved += l.args.netMoved; }
}
const pct = Number((gross - moved) * 10000n / gross) / 100;
console.log(JSON.stringify({ headBlock: head.toString(), settlements, payments: payments.toString(), gross: formatUnits(gross, 6), moved: formatUnits(moved, 6), pctNeverMoved: pct }, null, 2));
