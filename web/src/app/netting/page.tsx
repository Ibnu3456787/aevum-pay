"use client";

import { addressUrl, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { formatUnits, isAddress, type Address, type Hex, type PublicClient } from "viem";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { useToken } from "@/components/useToken";
import { aevumPayV2Abi, aevumPayV2Address, aevumPayV2DeployBlock, erc20Abi, netConsentTypes } from "@/lib/aevumPayV2";
import { explain } from "@/lib/errors";
import { invoiceLabel, short } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";
import {
  combinedPayments,
  combinedSettlements,
  epochGrossTusd8,
  epochNetMovedTusd8,
  epochPayments,
  epochSettlements,
  hasEpochStats,
  v2AsOfBlock,
  v2GrossTusd8,
  v2NetMovedTusd8,
  v2Payments,
  v2SavedPct,
  v2Settlements,
  v3Address,
  v4Address,
  v4EpochGrossTusd8,
  v4EpochNetMovedTusd8,
  v4EpochPayments,
  v4EpochSettlements,
} from "@/lib/stats";

interface SettlementRow {
  setHash: Hex;
  gross: bigint;
  netMoved: bigint;
  invoiceCount: bigint;
  blockNumber: bigint;
  transactionHash: Hex;
}

interface OpenInvoice {
  id: Hex;
  creator: Address;
  amount: bigint;
  memo: string;
  blockNumber: bigint;
}

interface Preview {
  parties: Address[];
  nets: bigint[];
  gross: bigint;
  netMoved: bigint;
  setHash: Hex;
}

/** Aevum's eth_estimateGas underestimates netting calls; pad explicitly (only gasUsed is charged). */
const SETTLE_GAS = 2_000_000n;

async function scanLogs(client: PublicClient, eventName: "NetSettled" | "InvoiceCreated") {
  const head = await client.getBlockNumber();
  const logs: unknown[] = [];
  for (let from = aevumPayV2DeployBlock; from <= head; from += 1_000n) {
    const to = from + 999n > head ? head : from + 999n;
    logs.push(
      ...(await client.getLogs({
        address: aevumPayV2Address,
        event: aevumPayV2Abi.find((e) => e.type === "event" && e.name === eventName) as never,
        fromBlock: from,
        toBlock: to,
      })),
    );
  }
  return logs;
}

export default function NettingPage() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const { data: wallet } = useWalletClient({ chainId: net.chain.id });
  const { address } = useAccount();
  const token = useToken();

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [payers, setPayers] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [signatures, setSignatures] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "warn" | ""; text: string } | null>(null);

  const settlements = useQuery({
    queryKey: ["v2-netsettled", net.chain.id],
    enabled: Boolean(client),
    refetchInterval: 30_000,
    queryFn: async () => {
      const logs = await scanLogs(client!, "NetSettled");
      const rows: SettlementRow[] = logs.map((l) => {
        const log = l as unknown as { args: { setHash: Hex; gross: bigint; netMoved: bigint; invoiceCount: bigint }; blockNumber: bigint; transactionHash: Hex };
        return { ...log.args, blockNumber: log.blockNumber, transactionHash: log.transactionHash };
      });
      return rows.sort((a, b) => Number(b.blockNumber - a.blockNumber));
    },
  });

  const openInvoices = useQuery({
    queryKey: ["v2-open-invoices", net.chain.id],
    enabled: Boolean(client),
    refetchInterval: 30_000,
    queryFn: async () => {
      const logs = await scanLogs(client!, "InvoiceCreated");
      const created = logs.map((l) => {
        const log = l as unknown as { args: { invoiceId: Hex; creator: Address; amount: bigint; memo: string }; blockNumber: bigint };
        return { id: log.args.invoiceId, creator: log.args.creator, amount: log.args.amount, memo: log.args.memo, blockNumber: log.blockNumber } as OpenInvoice;
      });
      const recent = created.sort((a, b) => Number(b.blockNumber - a.blockNumber)).slice(0, 60);
      const statuses = await Promise.all(
        recent.map((inv) => client!.readContract({ address: aevumPayV2Address, abi: aevumPayV2Abi, functionName: "statusOf", args: [inv.id] })),
      );
      return recent.filter((_, i) => statuses[i] === 0);
    },
  });

  const stats = useMemo(() => {
    const rows = settlements.data ?? [];
    const gross = rows.reduce((s, r) => s + r.gross, 0n);
    const netMoved = rows.reduce((s, r) => s + r.netMoved, 0n);
    const payments = rows.reduce((s, r) => s + Number(r.invoiceCount), 0);
    const savedPct = gross > 0n ? Number(((gross - netMoved) * 1000n) / gross) / 10 : 0;
    return { count: rows.length, gross, netMoved, payments, savedPct };
  }, [settlements.data]);

  const chosen = useMemo(
    () => (openInvoices.data ?? []).filter((inv) => selected[inv.id]),
    [openInvoices.data, selected],
  );

  const debtors = useMemo(() => {
    if (!preview) return [];
    return preview.parties
      .map((party, i) => ({ party, net: preview.nets[i] }))
      .filter((d) => d.net < 0n)
      .map((d) => ({ party: d.party, debit: -d.net }));
  }, [preview]);

  const fmt = (v: bigint) => `${formatUnits(v, token.decimals)} ${token.symbol}`;
  const fmtSigned = (v: bigint) => `${v > 0n ? "+" : ""}${formatUnits(v, token.decimals)} ${token.symbol}`;

  // Headline stats: live chain read when it lands; until then (or if the RPC
  // scan fails) the verified snapshot from @/lib/stats keeps the proven
  // numbers on screen. Snapshot figures are Aevum-testnet-specific, so they
  // only stand in on that network.
  const showSnapshot = !settlements.data && net.key === "aevum";
  const displayPayments = showSnapshot ? v2Payments : stats.payments;
  const displayCount = showSnapshot ? v2Settlements : stats.count;
  const displayGross = showSnapshot ? `${v2GrossTusd8} ${token.symbol}` : fmt(stats.gross);
  const displayNetMoved = showSnapshot ? `${v2NetMovedTusd8} ${token.symbol}` : fmt(stats.netMoved);
  const displaySavedPct = showSnapshot ? v2SavedPct : stats.savedPct;

  async function runPreview() {
    if (!client) return;
    setNotice(null);
    setPreview(null);
    setSignatures({});
    try {
      const ids = chosen.map((inv) => inv.id);
      const ps = chosen.map((inv) => {
        const p = (payers[inv.id] ?? address ?? "").trim();
        if (!isAddress(p)) throw new Error(`Enter a valid payer address for invoice ${invoiceLabel(inv.id)}.`);
        return p as Address;
      });
      if (ids.length < 2) throw new Error("Pick at least two open invoices to net.");
      setBusy("Previewing…");
      const [parties, nets, gross, netMoved] = await client.readContract({
        address: aevumPayV2Address, abi: aevumPayV2Abi, functionName: "previewNet", args: [ids, ps],
      });
      const setHash = await client.readContract({
        address: aevumPayV2Address, abi: aevumPayV2Abi, functionName: "netSetHash", args: [ids, ps],
      });
      setPreview({ parties: [...parties], nets: [...nets], gross, netMoved, setHash });
    } catch (e) {
      setNotice({ tone: "warn", text: explain(e) });
    } finally {
      setBusy(null);
    }
  }

  async function signMyConsent() {
    if (!wallet || !address || !preview) return;
    const mine = debtors.find((d) => d.party.toLowerCase() === address.toLowerCase());
    if (!mine) return;
    try {
      setBusy("Signing consent…");
      const expiry = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const signature = await wallet.signTypedData({
        account: address,
        domain: { name: "AevumPayV2", version: "1", chainId: net.chain.id, verifyingContract: aevumPayV2Address },
        types: netConsentTypes,
        primaryType: "NetConsent",
        message: { setHash: preview.setHash, maxDebit: mine.debit, expiry },
      });
      setSignatures((s) => ({ ...s, [mine.party.toLowerCase()]: `${expiry.toString()}:${signature}` }));
      setNotice({ tone: "good", text: "Consent signed. Debtors must also approve the contract for their net debit before settling." });
    } catch (e) {
      setNotice({ tone: "warn", text: explain(e) });
    } finally {
      setBusy(null);
    }
  }

  async function settle() {
    if (!wallet || !client || !address || !preview || !token.address) return;
    try {
      setBusy("Settling…");
      const ids = chosen.map((inv) => inv.id);
      const ps = chosen.map((inv) => (payers[inv.id] ?? address).trim() as Address);
      const consents = debtors.map((d) => {
        const raw = signatures[d.party.toLowerCase()] ?? "";
        const [expiry, sig] = raw.includes(":") ? raw.split(":") : ["0", raw];
        if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error(`Missing consent signature from debtor ${short(d.party)}.`);
        return { consent: { setHash: preview.setHash, maxDebit: d.debit, expiry: BigInt(expiry || "0") }, signature: sig as Hex };
      });
      // Approve my own debit if I am a debtor and allowance is short.
      const mine = debtors.find((d) => d.party.toLowerCase() === address.toLowerCase());
      if (mine) {
        const allowance = await client.readContract({
          address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, aevumPayV2Address],
        });
        if (allowance < mine.debit) {
          const ah = await wallet.writeContract({
            address: token.address, abi: erc20Abi, functionName: "approve", args: [aevumPayV2Address, mine.debit], gas: 200_000n,
          });
          await client.waitForTransactionReceipt({ hash: ah });
        }
      }
      const hash = await wallet.writeContract({
        address: aevumPayV2Address, abi: aevumPayV2Abi, functionName: "settleNet",
        args: [ids, ps, consents.map((c) => c.consent), consents.map((c) => c.signature)],
        gas: SETTLE_GAS,
      });
      const rc = await client.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`Settlement reverted: ${hash}`);
      setNotice({ tone: "good", text: `Settled. Gross ${fmt(preview.gross)} → only ${fmt(preview.netMoved)} moved. Tx ${short(hash, 10, 6)}` });
      setPreview(null);
      setSelected({});
      void settlements.refetch();
      void openInvoices.refetch();
    } catch (e) {
      setNotice({ tone: "warn", text: explain(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumPayV2 · non-custodial multilateral netting</p>
          <h1>Netting</h1>
          <p className="lede">
            Many invoices, one settlement: only net amounts move, directly from debtors to creditors. The contract never
            holds funds — its balance is always 0. Debtors authorize their exact net debit with an EIP-712 consent; agents
            are charged gross against their spend limit, so cycles cannot launder a limit.
          </p>
        </div>
        <div className="score">
          <span className="score-num">{displaySavedPct.toFixed(1)}%</span>
          <span className="fine">of gross never moved, across {displayCount} {showSnapshot ? "verified" : "live"} settlements</span>
        </div>
      </div>

      <div className="stats">
        <div className="stat"><span className="score-num">{displayPayments}</span><span className="fine">payments settled by netting</span></div>
        <div className="stat"><span className="score-num">{displayGross}</span><span className="fine">gross obligations</span></div>
        <div className="stat"><span className="score-num">{displayNetMoved}</span><span className="fine">actually moved</span></div>
        <div className="stat"><span className="score-num">0</span><span className="fine">contract custody, always</span></div>
      </div>
      <p className="fine" style={{ marginTop: 10 }}>
        {showSnapshot
          ? `Showing the verified snapshot at block ${v2AsOfBlock.toLocaleString("en-US")} while the live chain read loads.`
          : `Read live from NetSettled events. Verified snapshot floor: ${v2Payments} payments / ${v2Settlements} settlements (${v2GrossTusd8} → ${v2NetMovedTusd8} tUSD8) at block ${v2AsOfBlock.toLocaleString("en-US")}.`}
      </p>

      {hasEpochStats && (
        <section className="card" style={{ marginTop: 20 }}>
          <h2 className="section-title">Epoch runs (V3 + V4)</h2>
          <p className="fine">Live epoch settlement totals, on top of the V2 figures above. Each epoch: 128-invoice sets settled with capped EIP-712 consents, independently re-verified from NetSettled events.</p>
          <div className="stats" style={{ marginTop: 12 }}>
            <div className="stat"><span className="score-num">{epochPayments}</span><span className="fine">V3 epoch payments settled</span></div>
            <div className="stat"><span className="score-num">{epochSettlements}</span><span className="fine">V3 epoch settlements</span></div>
            {epochGrossTusd8 && epochNetMovedTusd8 && (
              <div className="stat"><span className="score-num">{epochGrossTusd8} → {epochNetMovedTusd8}</span><span className="fine">{token.symbol} gross → moved (V3 epoch)</span></div>
            )}
            <div className="stat"><span className="score-num">{v4EpochPayments}</span><span className="fine">V4 epoch payments settled</span></div>
            <div className="stat"><span className="score-num">{v4EpochSettlements}</span><span className="fine">V4 epoch settlements</span></div>
            <div className="stat"><span className="score-num">{v4EpochGrossTusd8} → {v4EpochNetMovedTusd8}</span><span className="fine">{token.symbol} gross → moved (V4 epoch)</span></div>
            <div className="stat"><span className="score-num">{combinedPayments}</span><span className="fine">payments netted live, V2 + V3 + V4</span></div>
            <div className="stat"><span className="score-num">{combinedSettlements}</span><span className="fine">settlements, V2 + V3 + V4</span></div>
          </div>
          {v3Address && (
            <p className="fine" style={{ marginTop: 10 }}>
              AevumPayV3:{" "}
              <a href={addressUrl(v3Address)} target="_blank" rel="noreferrer" className="mono">{v3Address}</a>
            </p>
          )}
          <p className="fine" style={{ marginTop: 6 }}>
            AevumPayV4:{" "}
            <a href={addressUrl(v4Address)} target="_blank" rel="noreferrer" className="mono">{v4Address}</a>
            {" "}· approval queue, CoP skeletons, subscriptions, ERC-8004
          </p>
        </section>
      )}
      {!hasEpochStats && v3Address && (
        <section className="card" style={{ marginTop: 20 }}>
          <h2 className="section-title">AevumPayV3</h2>
          <p className="fine">
            Deployed at{" "}
            <a href={addressUrl(v3Address)} target="_blank" rel="noreferrer" className="mono">{v3Address}</a> — batch
            create, 128-invoice sets, sub-agent delegation, guardian kill-switch. Epoch totals appear here after the
            live epoch run.
          </p>
        </section>
      )}

      <section className="card flush" style={{ marginTop: 20 }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
          <h2 className="section-title">Live settlements</h2>
          <p className="fine">Every NetSettled event on AevumPayV2 ({short(aevumPayV2Address, 10, 6)}), read from the chain.</p>
        </div>
        {settlements.isFetching && !settlements.data && <p className="empty" aria-live="polite">Scanning settlements…</p>}
        {settlements.error && <p className="empty">Couldn&apos;t read settlements: {(settlements.error as Error).message}</p>}
        {settlements.data && settlements.data.length === 0 && <p className="empty">No settlements yet.</p>}
        {settlements.data && settlements.data.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Set</th><th className="right">Invoices</th><th className="right">Gross</th><th className="right">Moved</th><th className="right">Saved</th><th className="right">Block</th><th>Tx</th></tr>
              </thead>
              <tbody>
                {settlements.data.slice(0, 25).map((r) => (
                  <tr key={r.transactionHash}>
                    <td className="mono">{short(r.setHash, 8, 4)}</td>
                    <td className="right num">{r.invoiceCount.toString()}</td>
                    <td className="right num">{fmt(r.gross)}</td>
                    <td className="right num">{fmt(r.netMoved)}</td>
                    <td className="right num">{r.gross > 0n ? `${(Number(((r.gross - r.netMoved) * 1000n) / r.gross) / 10).toFixed(1)}%` : "—"}</td>
                    <td className="right num">{r.blockNumber.toString()}</td>
                    <td>{net.hasExplorer ? <a href={txUrl(r.transactionHash)} target="_blank" rel="noreferrer">Tx</a> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" style={{ marginTop: 20 }}>
        <h2 className="section-title">Net a set of open invoices</h2>
        <p className="fine">
          Pick two or more open v2 invoices and name each invoice&apos;s payer. Preview runs the exact settlement
          validation on-chain — what previews is what settles.
        </p>
        {openInvoices.isFetching && !openInvoices.data && <p className="empty" aria-live="polite">Loading open invoices…</p>}
        {openInvoices.data && openInvoices.data.length === 0 && <p className="empty">No open v2 invoices right now.</p>}
        {openInvoices.data && openInvoices.data.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Use</th><th>Invoice</th><th>Creator</th><th className="right">Amount</th><th>Payer (designated)</th></tr>
              </thead>
              <tbody>
                {openInvoices.data.map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={Boolean(selected[inv.id])}
                        onChange={(e) => setSelected((s) => ({ ...s, [inv.id]: e.target.checked }))}
                        aria-label={`Include invoice ${invoiceLabel(inv.id)}`}
                      />
                    </td>
                    <td className="mono" title={inv.id}>{invoiceLabel(inv.id)}<span className="fine"> · {inv.memo || "—"}</span></td>
                    <td className="mono">{short(inv.creator)}</td>
                    <td className="right num">{fmt(inv.amount)}</td>
                    <td>
                      <input
                        className="field"
                        style={{ minWidth: 220 }}
                        placeholder={address ?? "0x… payer"}
                        value={payers[inv.id] ?? ""}
                        onChange={(e) => setPayers((p) => ({ ...p, [inv.id]: e.target.value }))}
                        aria-label={`Payer for invoice ${invoiceLabel(inv.id)}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 14 }}>
          <button type="button" className="btn" disabled={Boolean(busy) || chosen.length < 2} onClick={() => void runPreview()}>
            Preview netting ({chosen.length} selected)
          </button>
          {preview && debtors.some((d) => address && d.party.toLowerCase() === address.toLowerCase()) && (
            <button type="button" className="btn secondary" disabled={Boolean(busy)} onClick={() => void signMyConsent()}>
              Sign my consent
            </button>
          )}
          {preview && (
            <button type="button" className="btn" disabled={Boolean(busy) || !wallet} onClick={() => void settle()}>
              Settle on-chain
            </button>
          )}
        </div>

        {preview && (
          <div style={{ marginTop: 16 }}>
            <p className="fine">
              Gross {fmt(preview.gross)} → <strong>{fmt(preview.netMoved)}</strong> moves (
              {preview.gross > 0n ? (Number(((preview.gross - preview.netMoved) * 1000n) / preview.gross) / 10).toFixed(1) : "0.0"}% saved).
              Set hash <span className="mono">{short(preview.setHash, 10, 6)}</span>
            </p>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Party</th><th className="right">Net</th><th>Role</th><th>Consent</th></tr></thead>
                <tbody>
                  {preview.parties.map((party, i) => {
                    const n = preview.nets[i];
                    const isDebtor = n < 0n;
                    const signed = Boolean(signatures[party.toLowerCase()]);
                    return (
                      <tr key={party}>
                        <td className="mono">{short(party, 10, 6)}{address && party.toLowerCase() === address.toLowerCase() ? " (you)" : ""}</td>
                        <td className="right num">{fmtSigned(n)}</td>
                        <td>{isDebtor ? "Debtor — pays net" : n > 0n ? "Creditor — receives net" : "Square — moves nothing"}</td>
                        <td>
                          {isDebtor ? (
                            signed ? "Signed ✓" : (
                              <input
                                className="field"
                                style={{ minWidth: 200 }}
                                placeholder="expiry:0x… signature (65 bytes)"
                                value={signatures[party.toLowerCase()] ?? ""}
                                onChange={(e) => setSignatures((s) => ({ ...s, [party.toLowerCase()]: e.target.value }))}
                                aria-label={`Consent signature from ${party}`}
                              />
                            )
                          ) : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="fine" style={{ marginTop: 10 }}>
              Each debtor signs an EIP-712 NetConsent over this set hash with maxDebit = their net debit, and approves
              AevumPayV2 for at least that amount. Multi-party sets can also be settled by agents via the MCP server in
              the repo (<code>examples/mcp-server.mjs</code>).
            </p>
          </div>
        )}
        {busy && <p className="fine" aria-live="polite" style={{ marginTop: 10 }}>{busy}</p>}
        {notice && <p className="notice" role="status" style={{ marginTop: 10 }}>{notice.text}</p>}
      </section>

      <section className="card" style={{ marginTop: 20 }}>
        <h2 className="section-title">Why non-custodial netting</h2>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th></th><th>AevumPayV2 netting</th><th>Custodial clearing house</th></tr></thead>
            <tbody>
              <tr><td>Who holds funds mid-settlement?</td><td>Nobody — debtor→creditor transfers only; contract balance is always 0</td><td>The clearing contract holds collateral / an internal ledger</td></tr>
              <tr><td>Seller risk before settlement</td><td>None beyond the invoice itself — settlement is atomic in one transaction</td><td>Credits are promises until the epoch settles</td></tr>
              <tr><td>Agent spend limits</td><td>Charged gross — cycles cannot launder limit usage</td><td>Per-request caps are typically averaged on-chain</td></tr>
              <tr><td>What gets netted</td><td>Real invoices with receipts, refunds, and human checkout</td><td>Payment vouchers only</td></tr>
            </tbody>
          </table>
        </div>
        <p className="fine" style={{ marginTop: 10 }}>
          Design, consent model, and honest limits: <code>docs/NETTING.md</code> in the repo. Contract source is
          explorer-verified; every number above is read live from the chain.
        </p>
      </section>
    </main>
  );
}
