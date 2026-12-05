import { NextResponse } from "next/server";
import {
  BaseError, createPublicClient, createWalletClient, http, isAddress, isHex,
  parseAbi, parseSignature, type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { isAnvilAccount } from "@aevum-kit/aevum";
import { defaultNetwork } from "@/lib/env";
import { explain } from "@/lib/errors";

/**
 * x402 over invoices: every Aevum Pay invoice is an HTTP-402-payable resource.
 *
 *   GET  /api/x402/invoice/<id>
 *     -> 402 + PAYMENT-REQUIRED (base64) with the EIP-3009 requirements read
 *        from the chain (amount, nonce, merchant), or 200 with the receipt
 *        JSON when the invoice is already Paid.
 *   POST /api/x402/invoice/<id>   header X-PAYMENT: base64({from, validAfter,
 *        validBefore, signature})
 *     -> settles payWithAuthorization through the relayer (same rails as
 *        /api/relay: amount from chain, status must be Open, simulated first)
 *        and returns 200 + X-PAYMENT-RESPONSE with the tx hash and receipt.
 *
 * Targets AevumPayV4 when NEXT_PUBLIC_AEVUMPAY_V4_AEVUM is set (falling back to
 * the verified V4 deployment), else AevumPayV2 when NEXT_PUBLIC_AEVUMPAY_V2_AEVUM
 * is set, else v1. V4/V2 share the invoice ABI shape used here.
 * The payer needs tUSD8 only — no gas. Testnet only.
 */
export const runtime = "nodejs";

const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483" as const;
const MAX_WINDOW_SECONDS = 3600n;
const PER_IP_PER_MINUTE = 20;

const v4Address = (process.env.NEXT_PUBLIC_AEVUMPAY_V4_AEVUM?.trim() || "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2") as string;
const v2Address = (process.env.NEXT_PUBLIC_AEVUMPAY_V2_AEVUM?.trim() || "") as string;
const useV4 = isAddress(v4Address);
const useV2 = !useV4 && isAddress(v2Address);

const abiV1 = parseAbi([
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo))",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function payWithAuthorization(bytes32 invoiceId, address from, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
]);
const abiV2 = parseAbi([
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, uint256 amount, uint64 dueAt, uint64 paidAt, uint8 status, string memo, bytes32 pqAttestationHash))",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function payWithAuthorization(bytes32 invoiceId, address from, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function nameOf(address merchant) view returns (string)",
]);

interface InvoiceShape {
  creator: Hex;
  payer: Hex;
  amount: bigint;
  dueAt: bigint;
  paidAt: bigint;
  status: number;
  memo: string;
  pqAttestationHash?: Hex;
}

const STATUS = ["Open", "Paid", "Refunded", "Cancelled", "Expired"];
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

let cachedAccount: PrivateKeyAccount | null | undefined;
function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  const net = defaultNetwork;
  if (cachedAccount && isAnvilAccount(cachedAccount.address) && net.chain.id === 44005) cachedAccount = null;
  return cachedAccount ?? undefined;
}

const hits = new Map<string, number[]>();
function limited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > PER_IP_PER_MINUTE;
}
function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

function contractAddress(): Hex | undefined {
  if (useV4) return v4Address as Hex;
  if (useV2) return v2Address as Hex;
  return defaultNetwork.checkout;
}

async function readInvoice(id: Hex) {
  const net = defaultNetwork;
  const address = contractAddress();
  if (!address) return undefined;
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const abi = useV4 || useV2 ? abiV2 : abiV1;
  const invoice = (await client.readContract({
    address, abi, functionName: "invoiceOf", args: [id],
  })) as unknown as InvoiceShape;
  if (invoice.creator === "0x0000000000000000000000000000000000000000") return undefined;
  const status = Number(await client.readContract({ address, abi, functionName: "statusOf", args: [id] }));
  const nonce = await client.readContract({ address, abi, functionName: "authorizationNonce", args: [id] });
  let merchantName = "";
  let pendingNameChange = "";
  if (useV4 || useV2) {
    merchantName = await client.readContract({ address, abi: abiV2, functionName: "nameOf", args: [invoice.creator] }).catch(() => "");
  }
  if (useV4) {
    // Confirmation of Payee: surface a timelocked name change so payers can spot a rebrand in flight.
    const pending = await client.readContract({
      address, abi: parseAbi(["function pendingNameChangeOf(address merchant) view returns (string newName, uint64 executeAfter)"]),
      functionName: "pendingNameChangeOf", args: [invoice.creator],
    }).catch(() => undefined);
    if (pending && pending[0]) pendingNameChange = pending[0];
  }
  return { client, address, abi, invoice, status, nonce, merchantName, pendingNameChange };
}

function receiptJson(id: Hex, r: NonNullable<Awaited<ReturnType<typeof readInvoice>>>) {
  const inv = r.invoice;
  return {
    invoiceId: id,
    contract: r.address,
    status: STATUS[r.status],
    merchant: inv.creator,
    ...(r.merchantName ? { merchantName: r.merchantName } : {}),
    ...(r.pendingNameChange ? { merchantPendingNameChange: r.pendingNameChange } : {}),
    payer: inv.payer,
    amount: inv.amount.toString(),
    asset: TUSD8,
    memo: inv.memo,
    dueAt: inv.dueAt.toString(),
    paidAt: inv.paidAt.toString(),
    ...((useV4 || useV2) && inv.pqAttestationHash ? { pqAttestationHash: inv.pqAttestationHash } : {}),
  };
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isHex(id) || id.length !== 66) return fail("Malformed invoice id.");
  const r = await readInvoice(id as Hex).catch(() => undefined);
  if (!r) return fail("No invoice with this id exists on this network.", 404);

  if (r.status === 1) {
    return NextResponse.json({ paid: true, receipt: receiptJson(id as Hex, r) });
  }
  if (r.status !== 0) {
    return fail(`This invoice is ${STATUS[r.status]} and cannot be paid.`, 410);
  }

  const now = Math.floor(Date.now() / 1000);
  const requirements = {
    x402Version: 2,
    accepts: [{
      scheme: "exact",
      network: `eip155:${defaultNetwork.chain.id}`,
      asset: TUSD8,
      amount: r.invoice.amount.toString(),
      payTo: r.address,
      maxTimeoutSeconds: 3600,
      extra: {
        name: "tUSD8",
        version: "2",
        invoiceId: id,
        nonce: r.nonce,
        merchant: r.invoice.creator,
        ...(r.merchantName ? { merchantName: r.merchantName } : {}),
        ...(r.pendingNameChange ? { merchantPendingNameChange: r.pendingNameChange } : {}),
        memo: r.invoice.memo,
        validAfter: 0,
        validBefore: now + 3600,
        howToPay: "Sign EIP-3009 ReceiveWithAuthorization(from=you, to=payTo, value=amount, validAfter, validBefore, nonce) and POST it base64-encoded in X-PAYMENT as {from, validAfter, validBefore, signature}. The relayer settles; you need no gas.",
      },
    }],
  };
  return NextResponse.json(
    { paid: false, ...requirements, invoice: receiptJson(id as Hex, r) },
    { status: 402, headers: { "PAYMENT-REQUIRED": b64(requirements) } },
  );
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (limited(clientIp(req))) return fail("Too many requests. Wait a minute.", 429);
  const { id } = await ctx.params;
  if (!isHex(id) || id.length !== 66) return fail("Malformed invoice id.");

  const header = req.headers.get("x-payment");
  if (!header) return fail("Missing X-PAYMENT header. GET this URL first for the payment requirements.", 402);
  let payload: { from?: unknown; validAfter?: unknown; validBefore?: unknown; signature?: unknown };
  try {
    payload = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return fail("X-PAYMENT is not valid base64 JSON.");
  }
  const { from, validAfter, validBefore, signature } = payload;
  const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
  if (!(typeof from === "string" && isAddress(from)) || !isUint(validAfter) || !isUint(validBefore) ||
      !(typeof signature === "string" && isHex(signature))) {
    return fail("Malformed X-PAYMENT payload. Expected {from, validAfter, validBefore, signature}.");
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (BigInt(validBefore) > now + MAX_WINDOW_SECONDS) return fail("Signature window is too long (max 1 hour).");

  const account = relayer();
  if (!account) return fail("Gasless settlement isn't available right now. Use the pay page.", 503);

  const r = await readInvoice(id as Hex).catch(() => undefined);
  if (!r) return fail("No invoice with this id exists on this network.", 404);
  if (r.status !== 0) return fail("This invoice can't be paid anymore — it was already paid, cancelled, refunded, or expired.", 409);

  let v: bigint | undefined, rr: Hex, ss: Hex, yParity: number | undefined;
  try {
    ({ v, r: rr, s: ss, yParity } = parseSignature(signature as Hex));
  } catch {
    return fail("Invalid signature.");
  }
  const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);

  try {
    const call = {
      account,
      address: r.address,
      abi: r.abi,
      functionName: "payWithAuthorization",
      args: [id as Hex, from as Hex, BigInt(validAfter), BigInt(validBefore), vNum, rr, ss],
    } as const;
    await r.client.simulateContract(call);
    const wallet = createWalletClient({ account, chain: defaultNetwork.chain, transport: http() });
    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    const receipt = await r.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") return fail("Settlement transaction reverted.", 502);
    const after = await readInvoice(id as Hex);
    const response = { success: true, txHash: hash, invoiceId: id, network: `eip155:${defaultNetwork.chain.id}` };
    return NextResponse.json(
      { paid: true, ...response, receipt: after ? receiptJson(id as Hex, after) : undefined },
      { headers: { "X-PAYMENT-RESPONSE": b64(response) } },
    );
  } catch (e) {
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      return fail("The relayer is out of gas. Use the pay page for now.", 503);
    }
    return fail(explain(e));
  }
}
