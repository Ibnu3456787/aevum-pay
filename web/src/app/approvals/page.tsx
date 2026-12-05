"use client";

import { getLogsChunked, txUrl } from "@aevum-kit/aevum";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, getAbiItem, isAddress, parseUnits, type Hash, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useToast } from "@/components/Toast";
import { aevumPayV4Abi, aevumPayV4Address, aevumPayV4DeployBlock, approvalStatusLabel } from "@/lib/aevumPayV4";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";

interface QueueRow {
  requestId: bigint;
  invoiceId: Hex;
  agent: Hex;
  owner: Hex;
  amount: bigint;
  expiresAt: bigint;
  status: number;
  txHash: Hash;
}

export default function ApprovalsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [acting, setActing] = useState<string | null>(null);
  const [limitAgent, setLimitAgent] = useState("");
  const [limitAmount, setLimitAmount] = useState("");
  const [limitBusy, setLimitBusy] = useState(false);

  // Every queued agent payment on V4, newest first, with live status.
  const queue = useQuery({
    queryKey: ["v4-approval-queue", appChain.id],
    enabled: Boolean(client),
    refetchInterval: 20_000,
    queryFn: async (): Promise<QueueRow[]> => {
      const head = await client!.getBlockNumber();
      const logs = await getLogsChunked(client!, {
        address: aevumPayV4Address,
        event: getAbiItem({ abi: aevumPayV4Abi, name: "AgentPaymentRequested" }),
        fromBlock: aevumPayV4DeployBlock,
        toBlock: head,
      });
      const rows: QueueRow[] = [];
      for (const log of [...logs].reverse().slice(0, 60)) {
        const requestId = log.args.requestId as bigint;
        const req = await client!.readContract({
          address: aevumPayV4Address, abi: aevumPayV4Abi, functionName: "approvalRequestOf", args: [requestId],
        });
        rows.push({
          requestId,
          invoiceId: log.args.invoiceId as Hex,
          agent: log.args.agent as Hex,
          owner: req.owner,
          amount: log.args.amount as bigint,
          expiresAt: req.expiresAt,
          status: req.status,
          txHash: log.transactionHash,
        });
      }
      return rows;
    },
  });

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const mine = (queue.data ?? []).filter((r) => address && r.owner.toLowerCase() === address.toLowerCase());
  const myPending = mine.filter((r) => r.status === 0 && r.expiresAt > nowSec);
  const recent = (queue.data ?? []).slice(0, 12);

  async function act(row: QueueRow, action: "approveAgentPayment" | "rejectAgentPayment") {
    if (!onChain) return;
    setActing(`${action}-${row.requestId}`);
    try {
      const { request } = await simulateContract(config, {
        address: aevumPayV4Address, abi: aevumPayV4Abi, functionName: action, args: [row.requestId], chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      toast(action === "approveAgentPayment" ? "Approved — payment executed on-chain." : "Rejected — invoice stays open for a human to pay.");
      await queryClient.invalidateQueries({ queryKey: ["v4-approval-queue"] });
    } catch (e) {
      toast(explain(e), "bad");
    } finally {
      setActing(null);
    }
  }

  async function setLimit() {
    if (!onChain || !isAddress(limitAgent.trim())) return;
    setLimitBusy(true);
    try {
      const limit = limitAmount.trim() === "" ? 0n : parseUnits(limitAmount.trim(), token.decimals);
      const { request } = await simulateContract(config, {
        address: aevumPayV4Address, abi: aevumPayV4Abi, functionName: "setAgentAutoApproveLimit",
        args: [limitAgent.trim() as Hex, limit], chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      toast(limit === 0n ? "Auto-approve limit cleared (queue disabled for this agent)." : "Auto-approve limit set.");
      setLimitAmount("");
    } catch (e) {
      toast(explain(e), "bad");
    } finally {
      setLimitBusy(false);
    }
  }

  const fmt = (v: bigint) => `${formatUnits(v, token.decimals)} ${token.symbol}`;
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const statusOf = (r: QueueRow) => (r.status === 0 && r.expiresAt <= nowSec ? "Expired" : approvalStatusLabel[r.status]);

  const row = (r: QueueRow, withActions: boolean) => (
    <li key={r.requestId.toString()} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
      <span style={{ fontSize: 14 }}>
        <strong>#{r.requestId.toString()}</strong> · {fmt(r.amount)} · agent <code>{short(r.agent)}</code> ·{" "}
        <Link href={`/pay/${r.invoiceId}`}>invoice {short(r.invoiceId)}</Link> · <span className="tag">{statusOf(r)}</span>
        {r.status === 0 && <> · expires {new Date(Number(r.expiresAt) * 1000).toLocaleString()}</>}
      </span>
      <span style={{ display: "flex", gap: 8 }}>
        {withActions && r.status === 0 && r.expiresAt > nowSec && (
          <>
            <button type="button" className="btn small" disabled={acting !== null} onClick={() => act(r, "approveAgentPayment")}>
              {acting === `approveAgentPayment-${r.requestId}` ? "Approving…" : "Approve & pay"}
            </button>
            <button type="button" className="btn secondary small" disabled={acting !== null} onClick={() => act(r, "rejectAgentPayment")}>
              {acting === `rejectAgentPayment-${r.requestId}` ? "Rejecting…" : "Reject"}
            </button>
          </>
        )}
        {net.hasExplorer && (
          <a className="copy-btn" href={txUrl(r.txHash)} target="_blank" rel="noreferrer">Request tx</a>
        )}
      </span>
    </li>
  );

  return (
    <main className="shell" style={{ maxWidth: 920 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumPayV4 · human approval queue</p>
          <h1>Agent payment approvals</h1>
          <p className="lede">
            Small agent payments execute instantly. Anything above an agent&apos;s auto-approve limit waits here for the
            owner&apos;s decision — approval re-runs every rail (limit, allowlist, expiry) before a single unit moves.
            Guardians can kill an agent, but they can never approve.
          </p>
        </div>
      </div>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>Waiting for you</h2>
        <p className="sub">Pending requests from agents you own. Requests expire after 24 hours.</p>
        {!isConnected && <p className="fine">Connect the owner wallet to see and act on your queue.</p>}
        {isConnected && !onChain && <p className="fine">Switch to {appChain.name} to act on the queue.</p>}
        {queue.isLoading && <p className="fine">Reading the queue from chain…</p>}
        {queue.error && <p className="fine">Could not read the queue: {explain(queue.error)}</p>}
        {onChain && !queue.isLoading && myPending.length === 0 && (
          <p className="fine">Nothing waiting. When one of your agents tries to pay above its auto-approve limit, the request lands here.</p>
        )}
        {myPending.length > 0 && <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{myPending.map((r) => row(r, true))}</ul>}
      </section>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>Set an auto-approve limit</h2>
        <p className="sub">
          Per agent, per payment. Payments at or below the limit execute immediately; above it they queue here.
          Leave the amount empty (or 0) to disable the queue for that agent.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" }}>
          <div style={{ flex: "1 1 280px" }}>
            <label className="field-label" htmlFor="limit-agent">Agent address</label>
            <input id="limit-agent" className="field" placeholder="0x…" value={limitAgent} onChange={(e) => setLimitAgent(e.target.value)} />
          </div>
          <div style={{ flex: "0 1 180px" }}>
            <label className="field-label" htmlFor="limit-amount">Auto-approve up to ({token.symbol})</label>
            <input id="limit-amount" className="field" inputMode="decimal" placeholder="0.002" value={limitAmount} onChange={(e) => setLimitAmount(e.target.value)} />
          </div>
          <button type="button" className="btn" disabled={!onChain || limitBusy || !isAddress(limitAgent.trim())} onClick={setLimit}>
            {limitBusy ? "Setting…" : "Set limit"}
          </button>
        </div>
        <p className="field-hint">Only the agent&apos;s root owner can set this — sub-agent requests also come to the root owner.</p>
      </section>

      <section className="card">
        <h2>Recent queue activity (all owners)</h2>
        <p className="sub">Live from <code>AgentPaymentRequested</code> events on AevumPayV4 — the queue is public and auditable.</p>
        {queue.isLoading && <p className="fine">Loading…</p>}
        {!queue.isLoading && recent.length === 0 && <p className="fine">No requests yet on this deployment.</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{recent.map((r) => row(r, false))}</ul>
      </section>
    </main>
  );
}
