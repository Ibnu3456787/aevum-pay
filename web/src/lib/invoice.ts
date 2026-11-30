import type { Hex } from "viem";

/** Short, human-friendly label for a bytes32 invoice id. */
export function invoiceLabel(invoiceId: Hex): string {
  return `#${invoiceId.slice(2, 6).toUpperCase()}-${invoiceId.slice(-4).toUpperCase()}`;
}

export function short(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** AevumPay status enum (0 Open, 1 Paid, 2 Refunded, 3 Cancelled, 4 Expired). */
export type InvoiceStatus = 0 | 1 | 2 | 3 | 4;

export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  0: "Open",
  1: "Paid",
  2: "Refunded",
  3: "Cancelled",
  4: "Expired",
};

export const STATUS_TONE: Record<InvoiceStatus, "good" | "warn" | ""> = {
  0: "",
  1: "good",
  2: "warn",
  3: "warn",
  4: "warn",
};

/** `statusOf` never stores Expired — derive it the same way the contract does. */
export function deriveStatus(status: number, dueAt: bigint, nowSeconds = Math.floor(Date.now() / 1000)): InvoiceStatus {
  if (status === 0 && dueAt !== 0n && nowSeconds > Number(dueAt)) return 4;
  return status as InvoiceStatus;
}

export function formatDue(dueAt: bigint): string {
  if (dueAt === 0n) return "No expiry";
  return new Date(Number(dueAt) * 1000).toLocaleString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "in 3 days" / "2 hours ago" style relative time. */
export function relativeDue(dueAt: bigint, nowSeconds = Math.floor(Date.now() / 1000)): string {
  if (dueAt === 0n) return "No expiry";
  const diff = Number(dueAt) - nowSeconds;
  const abs = Math.abs(diff);
  const unit: [number, string][] = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [seconds, name] of unit) {
    if (abs >= seconds) {
      const n = Math.floor(abs / seconds);
      return diff > 0 ? `in ${n} ${name}${n > 1 ? "s" : ""}` : `${n} ${name}${n > 1 ? "s" : ""} ago`;
    }
  }
  return diff > 0 ? "in less than a minute" : "just expired";
}

/** Parse a `datetime-local` input value into a unix timestamp (seconds), or 0 for "no expiry". */
export function parseDueInput(value: string): bigint {
  if (!value) return 0n;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return 0n;
  return BigInt(Math.floor(ms / 1000));
}

/** Format a unix timestamp (seconds) for a `datetime-local` input. */
export function toDueInput(dueAt: bigint): string {
  if (dueAt === 0n) return "";
  const d = new Date(Number(dueAt) * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
