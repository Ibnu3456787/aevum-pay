#!/usr/bin/env python3
"""Regenerate web/src/lib/aevumPayAbi.ts from the compiled contract artifact.

Usage (from aevum-pay/):
    forge build --root contracts   # or: cd contracts && forge build
    python3 tools/gen-abi.py
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
ARTIFACT = ROOT / "contracts/out/AevumPay.sol/AevumPay.json"
OUT = ROOT / "web/src/lib/aevumPayAbi.ts"


def typ(p):
    t = p["type"]
    if t.startswith("tuple"):
        inner = ", ".join(f"{typ(c)} {c['name']}" for c in p["components"])
        return f"({inner}){t[len('tuple'):]}"
    return t


def fmt_params(params):
    return ", ".join(f"{typ(p)} {p['name']}" for p in params)


def fmt_fn(e):
    mut = e.get("stateMutability", "")
    mut_s = "" if mut in ("nonpayable", "") else f" {mut}"
    outs = fmt_params(e.get("outputs", []))
    ret = f" returns ({outs})" if outs else ""
    return f"function {e['name']}({fmt_params(e.get('inputs', []))}){mut_s}{ret}"


def fmt_ev(e):
    ins = ", ".join(
        f"{typ(p)}{' indexed' if p.get('indexed') else ''} {p['name']}"
        for p in e.get("inputs", [])
    )
    return f"event {e['name']}({ins})"


def fmt_err(e):
    return f"error {e['name']}({fmt_params(e.get('inputs', []))})"


def main():
    abi = json.loads(ARTIFACT.read_text())["abi"]
    lines = []
    for e in abi:
        if e["type"] == "function":
            lines.append(fmt_fn(e))
        elif e["type"] == "event":
            lines.append(fmt_ev(e))
        elif e["type"] == "error":
            lines.append(fmt_err(e))
    need_fn = {
        "createInvoice", "payAsAgent", "payAsAgentWithAuthorization",
        "registerAgent", "revokeAgent", "refund", "cancelInvoice",
        "invoiceOf", "agentOf", "spentOf", "remainingSpend", "statusOf",
        "authorizationNonce", "pay", "payWithAuthorization", "isPaid",
        "isAgentActive", "token",
    }
    have_fn = {e["name"] for e in abi if e["type"] == "function"}
    need_ev = {
        "InvoiceCreated", "Paid", "Refunded", "InvoiceCancelled",
        "AgentRegistered", "AgentRevoked", "AgentPayment",
    }
    have_ev = {e["name"] for e in abi if e["type"] == "event"}
    assert need_fn <= have_fn, need_fn - have_fn
    assert need_ev <= have_ev, need_ev - have_ev
    header = (
        "// Generated from contracts/out/AevumPay.sol/AevumPay.json — do not edit by hand.\n"
        "// Regenerate after any contract change: run `forge build` in aevum-pay/contracts,\n"
        "// then `python3 tools/gen-abi.py` from aevum-pay/.\n"
        'import { parseAbi } from "viem";\n'
        "\n"
        "/** ABI of contracts/src/AevumPay.sol (Solidity 0.8.24, Shanghai). */\n"
        "export const aevumPayAbi = parseAbi([\n"
    )
    body = ",\n".join(f'  "{s}"' for s in lines)
    OUT.write_text(header + body + "\n]);\n")
    print(f"wrote {len(lines)} abi entries to {OUT}")


if __name__ == "__main__":
    main()
