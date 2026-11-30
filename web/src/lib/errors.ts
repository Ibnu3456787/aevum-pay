import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      // AevumPay custom errors (see contracts/src/AevumPay.sol).
      if (name === "AlreadyPaid") return "This invoice is already paid. Ask the seller for a new invoice.";
      if (name === "AmountMismatch") return "The amount doesn't match the invoice exactly. AevumPay only accepts the exact invoice amount.";
      if (name === "InvoiceExpired") return "This invoice is past its due date and can no longer be paid.";
      if (name === "InvoiceNotOpen") return "This invoice can't be paid anymore — it was cancelled, refunded, or already paid.";
      if (name === "InvoiceNotFound") return "No invoice with this id exists on this network. Check the link and the network.";
      if (name === "NotCreator") return "Only the person who created this invoice can do that.";
      if (name === "NotPaid") return "Only a paid invoice can be refunded.";
      if (name === "ZeroAmount") return "The amount must be more than zero.";
      if (name === "ZeroAddress") return "That address is empty (0x000…0).";
      if (name === "InvalidDueDate") return "The due date must be in the future. Pick a later date or leave it empty.";
      if (name === "AgentNotFound") return "That agent isn't registered on this network.";
      if (name === "AgentAlreadyRegistered") return "This agent address is already registered. Revoke it first to change its limit.";
      if (name === "AgentIsRevoked") return "This agent was revoked by its owner. It can't pay anymore.";
      if (name === "AgentExpired") return "This agent's session has expired. The owner needs to register it again.";
      if (name === "SpendLimitExceeded") return "This payment would take the agent past its spending limit. Raise the limit or use a smaller invoice.";
      if (name === "NameTaken") return "Another active agent already uses that name. Pick a different one.";
      if (name === "EmptyName") return "Give the agent a name.";
      if (name === "InvalidSpendLimit") return "The spending limit must be more than zero.";
      if (name === "InvalidExpiry") return "The agent expiry must be in the future.";
      if (name === "NotAgentOwner") return "Only the agent's owner can do that.";
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this invoice or amount. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in the paying wallet for this invoice.";
      if (/allowance/i.test(reason)) return "The approval is lower than the invoice amount. Approve again.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas. Get some from the faucet, or use Gasless mode.";
    return error.shortMessage;
  }
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
