import { NextResponse } from "next/server";

/**
 * x402 discovery for Aevum Pay: every invoice is an HTTP-402-payable resource.
 * GET /api/x402/invoice/<invoiceId> returns the payment requirements (402)
 * or the on-chain receipt (200). See examples/x402-pay.mjs for a client.
 */
export async function GET() {
  return NextResponse.json({
    service: "Aevum Pay x402",
    description:
      "Pay any Aevum Pay invoice over HTTP 402 with a gasless EIP-3009 signature. The invoice is the receipt: settlement flips it to Paid on-chain.",
    network: "eip155:44005",
    asset: "0x456569838f1d43009A91ebA4263147Afd7233483",
    resources: [
      {
        path: "/api/x402/invoice/<invoiceId>",
        method: "GET",
        returns: "402 + PAYMENT-REQUIRED with EIP-3009 requirements, or 200 with the receipt when Paid",
      },
      {
        path: "/api/x402/invoice/<invoiceId>",
        method: "POST",
        headers: { "X-PAYMENT": "base64({from, validAfter, validBefore, signature})" },
        returns: "200 + X-PAYMENT-RESPONSE {txHash} and the on-chain receipt",
      },
    ],
    client: "examples/x402-pay.mjs in https://github.com/Ibnu3456787/aevum-pay",
  });
}
