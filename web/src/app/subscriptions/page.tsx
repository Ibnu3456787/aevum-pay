"use client";

import { erc20Abi, getLogsChunked, txUrl } from "@aevum-kit/aevum";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, getAbiItem, parseUnits, type Hash, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useToast } from "@/components/Toast";
import {
  aevumPayV4Address,
  aevumSubscriptionsAbi,
  aevumSubscriptionsAddress,
  aevumSubscriptionsDeployBlock,
} from "@/lib/aevumPayV4";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";

interface PlanRow {
  planId: bigint;
  merchant: Hex;
  amount: bigint;
  intervalSeconds: bigint;
  memo: string;
  active: boolean;
  txHash: Hash;
}

interface SubRow {
  subId: bigint;
  planId: bigint;
  subscriber: Hex;
  agent: Hex;
  periodsPaid: number;
  maxPeriods: number;
  nextDueAt: bigint;
  active: boolean;
  plan?: PlanRow;
}

const ZERO = "0x0000000000000000000000000000000000000000";

export default function SubscriptionsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [busy, setBusy] = useState<string | null>(null);
  const [planAmount, setPlanAmount] = useState("");
  const [planInterval, setPlanInterval] = useState("60");
  const [planMemo, setPlanMemo] = useState("");
  const [maxPeriods, setMaxPeriods] = useState<Record<string, string>>({});

  const data = useQuery({
    queryKey: ["v4-subscriptions", appChain.id, address],
    enabled: Boolean(client),
    refetchInterval: 20_000,
    queryFn: async (): Promise<{ plans: PlanRow[]; subs: SubRow[]; allowance: bigint }> => {
      const head = await client!.getBlockNumber();
      const planLogs = await getLogsChunked(client!, {
        address: aevumSubscriptionsAddress,
        event: getAbiItem({ abi: aevumSubscriptionsAbi, name: "PlanCreated" }),
        fromBlock: aevumSubscriptionsDeployBlock,
        toBlock: head,
      });
      const plans: PlanRow[] = [];
      for (const log of [...planLogs].reverse().slice(0, 40)) {
        const planId = log.args.planId as bigint;
        const p = await client!.readContract({
          address: aevumSubscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "planOf", args: [planId],
        });
        plans.push({ planId, merchant: p.merchant, amount: p.amount, intervalSeconds: p.intervalSeconds, memo: p.memo, active: p.active, txHash: log.transactionHash });
      }
      const subLogs = await getLogsChunked(client!, {
        address: aevumSubscriptionsAddress,
        event: getAbiItem({ abi: aevumSubscriptionsAbi, name: "Subscribed" }),
        fromBlock: aevumSubscriptionsDeployBlock,
        toBlock: head,
      });
      const subs: SubRow[] = [];
      for (const log of [...subLogs].reverse().slice(0, 60)) {
        const subId = log.args.subId as bigint;
        const s = await client!.readContract({
          address: aevumSubscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: "subscriptionOf", args: [subId],
        });
        subs.push({
          subId, planId: s.planId, subscriber: s.subscriber, agent: s.agent,
          periodsPaid: s.periodsPaid, maxPeriods: s.maxPeriods, nextDueAt: s.nextDueAt, active: s.active,
          plan: plans.find((p) => p.planId === s.planId),
        });
      }
      let allowance = 0n;
      if (address && token.address) {
        allowance = await client!.readContract({
          address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, aevumPayV4Address],
        });
      }
      return { plans, subs, allowance };
    },
  });

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const fmt = (v: bigint) => `${formatUnits(v, token.decimals)} ${token.symbol}`;
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const every = (s: bigint) => (s < 3600n ? `${s}s` : s < 86400n ? `${Number(s) / 3600}h` : `${Number(s) / 86400}d`);

  async function run(label: string, fn: () => Promise<Hash>, done: string) {
    if (!onChain) return;
    setBusy(label);
    try {
      const hash = await fn();
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      toast(done);
      await queryClient.invalidateQueries({ queryKey: ["v4-subscriptions"] });
    } catch (e) {
      toast(explain(e), "bad");
    } finally {
      setBusy(null);
    }
  }

  const write = async (functionName: string, args: unknown[]) => {
    const { request } = await simulateContract(config, {
      address: aevumSubscriptionsAddress, abi: aevumSubscriptionsAbi, functionName: functionName as never, args: args as never, chainId: appChain.id,
    });
    return writeContract(config, request);
  };

  const createPlan = () =>
    run("create-plan", async () => {
      const amount = parseUnits(planAmount.trim(), token.decimals);
      const interval = BigInt(Math.max(60, parseInt(planInterval, 10) || 60));
      return write("createPlan", [amount, interval, planMemo.trim() || "subscription"]);
    }, "Plan created on-chain.");

  const approveV4 = () =>
    run("approve", async () => {
      const { request } = await simulateContract(config, {
        address: token.address!, abi: erc20Abi, functionName: "approve", args: [aevumPayV4Address, 2n ** 256n - 1n], chainId: appChain.id,
      });
      return writeContract(config, request);
    }, "AevumPayV4 approved — collections can pull each period.");

  const subscribe = (plan: PlanRow) =>
    run(`sub-${plan.planId}`, async () => {
      const mp = parseInt(maxPeriods[plan.planId.toString()] ?? "0", 10) || 0;
      return write("subscribe", [plan.planId, mp]);
    }, "Subscribed. Period 1 is collectable immediately.");

  const collect = (sub: SubRow) => run(`collect-${sub.subId}`, () => write("collectSubscription", [sub.subId]), "Period collected — invoice created and paid atomically.");
  const cancel = (sub: SubRow) => run(`cancel-${sub.subId}`, () => write("cancelSubscription", [sub.subId]), "Subscription cancelled. No further periods can be collected.");
  const deactivate = (plan: PlanRow) => run(`deact-${plan.planId}`, () => write("deactivatePlan", [plan.planId]), "Plan deactivated — no new subscriptions or collections.");

  const mySubs = (data.data?.subs ?? []).filter((s) => address && s.subscriber.toLowerCase() === address.toLowerCase());
  const dueSubs = (data.data?.subs ?? []).filter((s) => s.active && s.nextDueAt <= nowSec).slice(0, 8);

  return (
    <main className="shell" style={{ maxWidth: 920 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumSubscriptions · recurring payments</p>
          <h1>Subscriptions</h1>
          <p className="lede">
            Recurring billing on the same non-custodial rails: every period mints a real invoice and pays it atomically.
            Missed periods are forgiven, never stacked — a keeper can only ever collect the current period. Subscriptions
            can also be funded by an agent, debited gross against its spend limit.
          </p>
        </div>
      </div>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>Create a plan</h2>
        <p className="sub">You are the merchant. Subscribers approve AevumPayV4 once; collections pull each period.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" }}>
          <div style={{ flex: "0 1 170px" }}>
            <label className="field-label" htmlFor="plan-amount">Amount ({token.symbol})</label>
            <input id="plan-amount" className="field" inputMode="decimal" placeholder="0.003" value={planAmount} onChange={(e) => setPlanAmount(e.target.value)} />
          </div>
          <div style={{ flex: "0 1 170px" }}>
            <label className="field-label" htmlFor="plan-interval">Every (seconds, min 60)</label>
            <input id="plan-interval" className="field" inputMode="numeric" value={planInterval} onChange={(e) => setPlanInterval(e.target.value)} />
          </div>
          <div style={{ flex: "1 1 220px" }}>
            <label className="field-label" htmlFor="plan-memo">Memo</label>
            <input id="plan-memo" className="field" placeholder="hosting plan" value={planMemo} onChange={(e) => setPlanMemo(e.target.value)} />
          </div>
          <button type="button" className="btn" disabled={!onChain || busy !== null || !planAmount.trim()} onClick={createPlan}>
            {busy === "create-plan" ? "Creating…" : "Create plan"}
          </button>
        </div>
        {onChain && data.data && data.data.allowance === 0n && (
          <p className="field-hint">
            To subscribe to a plan you first approve AevumPayV4 to pull {token.symbol}.{" "}
            <button type="button" className="copy-btn" disabled={busy !== null} onClick={approveV4}>
              {busy === "approve" ? "Approving…" : "Approve AevumPayV4"}
            </button>
          </p>
        )}
      </section>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>Plans</h2>
        <p className="sub">Live from <code>PlanCreated</code> events. Set max periods to 0 for “until cancelled”.</p>
        {data.isLoading && <p className="fine">Reading plans from chain…</p>}
        {data.error && <p className="fine">Could not read plans: {explain(data.error)}</p>}
        {!data.isLoading && (data.data?.plans.length ?? 0) === 0 && <p className="fine">No plans yet — create the first one above.</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {(data.data?.plans ?? []).map((p) => (
            <li key={p.planId.toString()} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 14 }}>
                <strong>Plan #{p.planId.toString()}</strong> · {fmt(p.amount)} every {every(p.intervalSeconds)} · “{p.memo}” · merchant <code>{short(p.merchant)}</code>{" "}
                <span className="tag">{p.active ? "Active" : "Deactivated"}</span>
              </span>
              <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {p.active && (
                  <>
                    <input
                      className="field" style={{ width: 110 }} inputMode="numeric" placeholder="max periods"
                      aria-label={`Max periods for plan ${p.planId}`}
                      value={maxPeriods[p.planId.toString()] ?? ""}
                      onChange={(e) => setMaxPeriods((m) => ({ ...m, [p.planId.toString()]: e.target.value }))}
                    />
                    <button type="button" className="btn small" disabled={!onChain || busy !== null} onClick={() => subscribe(p)}>
                      {busy === `sub-${p.planId}` ? "Subscribing…" : "Subscribe"}
                    </button>
                  </>
                )}
                {p.active && address && p.merchant.toLowerCase() === address.toLowerCase() && (
                  <button type="button" className="btn secondary small" disabled={busy !== null} onClick={() => deactivate(p)}>
                    {busy === `deact-${p.planId}` ? "Deactivating…" : "Deactivate"}
                  </button>
                )}
                {net.hasExplorer && <a className="copy-btn" href={txUrl(p.txHash)} target="_blank" rel="noreferrer">Plan tx</a>}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card" style={{ marginBottom: 20 }}>
        <h2>My subscriptions</h2>
        {!isConnected && <p className="fine">Connect a wallet to see your subscriptions.</p>}
        {isConnected && mySubs.length === 0 && !data.isLoading && <p className="fine">None yet — subscribe to a plan above.</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {mySubs.map((s) => (
            <li key={s.subId.toString()} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 14 }}>
                <strong>Sub #{s.subId.toString()}</strong> · plan #{s.planId.toString()}
                {s.plan ? <> · {fmt(s.plan.amount)} every {every(s.plan.intervalSeconds)}</> : null}
                {" "}· paid {s.periodsPaid}{s.maxPeriods > 0 ? `/${s.maxPeriods}` : ""} periods
                {s.agent !== ZERO && <> · agent-funded <code>{short(s.agent)}</code></>}
                {" "}<span className="tag">{s.active ? (s.nextDueAt <= nowSec ? "Due now" : `Next ${new Date(Number(s.nextDueAt) * 1000).toLocaleTimeString()}`) : "Ended"}</span>
              </span>
              <span style={{ display: "flex", gap: 8 }}>
                {s.active && s.nextDueAt <= nowSec && (
                  <button type="button" className="btn small" disabled={!onChain || busy !== null} onClick={() => collect(s)}>
                    {busy === `collect-${s.subId}` ? "Collecting…" : "Collect period"}
                  </button>
                )}
                {s.active && (
                  <button type="button" className="btn secondary small" disabled={!onChain || busy !== null} onClick={() => cancel(s)}>
                    {busy === `cancel-${s.subId}` ? "Cancelling…" : "Cancel"}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Due now (anyone can collect)</h2>
        <p className="sub">Collections are permissionless — a keeper, the merchant, or you. Each collect creates and pays that period&apos;s invoice in one transaction.</p>
        {dueSubs.length === 0 && <p className="fine">Nothing due right now.</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {dueSubs.map((s) => (
            <li key={s.subId.toString()} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 14 }}>
                <strong>Sub #{s.subId.toString()}</strong> · plan #{s.planId.toString()}
                {s.plan ? <> · {fmt(s.plan.amount)} → <code>{short(s.plan.merchant)}</code></> : null}
                {" "}· subscriber <code>{short(s.subscriber)}</code>
              </span>
              <button type="button" className="btn small" disabled={!onChain || busy !== null} onClick={() => collect(s)}>
                {busy === `collect-${s.subId}` ? "Collecting…" : "Collect"}
              </button>
            </li>
          ))}
        </ul>
        <p className="field-hint">Collected periods appear as ordinary paid invoices — see <Link href="/activity">Activity</Link>.</p>
      </section>
    </main>
  );
}
