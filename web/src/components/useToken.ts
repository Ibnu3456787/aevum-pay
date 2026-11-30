"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { useNetwork } from "@/lib/network";
import { aevumPayAbi } from "@/lib/aevumPayAbi";

/**
 * The payment token. Read from AevumPay.token() when an AevumPay is configured (works for
 * the local MockUSD8 too); otherwise tUSD8 on Aevum.
 */
export function useToken() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const fromAevumPay = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "token",
    chainId: appChain.id,
    query: { enabled: Boolean(aevumPayAddress) },
  });
  const address: Address | undefined = fromAevumPay.data ?? (net.key === "local" ? undefined : TUSD8_ADDRESS);
  const meta = useReadContracts({
    contracts: address
      ? [
          { address, abi: erc20Abi, functionName: "decimals", chainId: appChain.id },
          { address, abi: erc20Abi, functionName: "symbol", chainId: appChain.id },
        ]
      : [],
    query: { enabled: Boolean(address) },
  });
  const decimals = (meta.data?.[0]?.result as number | undefined) ?? 6;
  const symbol = (meta.data?.[1]?.result as string | undefined) ?? "tUSD8";
  return { address, decimals, symbol, isLoading: fromAevumPay.isLoading || meta.isLoading };
}
