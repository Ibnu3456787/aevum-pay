/**
 * Single source of truth for the headline Aevum Pay numbers shown on the
 * Netting and Docs pages.
 *
 * V2 numbers are the verified chain-wide snapshot at block 4,745,451
 * (two independent `NetSettled` event reads — see ONCHAIN-EVIDENCE.md §G
 * and docs/NETTING.md). The Netting page still reads the chain live and
 * shows live totals when the read lands; these constants are the floor it
 * displays while loading or if the RPC scan fails, so the verified
 * numbers never disappear.
 *
 * EPOCH / V3 PLACEHOLDERS — fill these in after the live epoch run:
 *   epochPayments     payments settled in the epoch run (0 = hide section)
 *   epochSettlements  settlements in the epoch run (0 = hide section)
 *   epochGrossTusd8   gross obligations, decimal string e.g. "12.40" ("" = omit)
 *   epochNetMovedTusd8 amount that actually moved, decimal string ("" = omit)
 *   v3Address         deployed AevumPayV3 address ("" = hide V3 rows)
 * Pages hide every zero/empty epoch and V3 section gracefully, so it is
 * safe to fill these one at a time and rebuild.
 */

/** Payments settled by V2 netting, verified snapshot. */
export const v2Payments = 903;
/** Netting settlements on V2, verified snapshot. */
export const v2Settlements = 129;
/** Gross obligations across those settlements (tUSD8, decimal string). */
export const v2GrossTusd8 = "6.29";
/** Amount that actually moved (tUSD8, decimal string). */
export const v2NetMovedTusd8 = "1.531";
/** Share of gross that never moved, percent with one decimal. */
export const v2SavedPct = 75.7;
/** Block the V2 snapshot was verified at. */
export const v2AsOfBlock = 4_745_451;

/** Epoch-run payments: 96 sets × 128 invoices, verified from NetSettled events (ONCHAIN-EVIDENCE §H). */
export const epochPayments = 12288;
/** Epoch-run settlements. */
export const epochSettlements = 96;
/** Epoch-run gross (tUSD8 decimal string): 24,578,062 base units. */
export const epochGrossTusd8 = "24.578";
/** Epoch-run amount moved (tUSD8 decimal string): 1,632,846 base units (93.4% never moved). */
export const epochNetMovedTusd8 = "1.633";
/** Deployed AevumPayV3 address (block 4,863,145). */
export const v3Address = "0x72dd648737ded62a2bd101d4d4df9eb74319a3b4";

/** V4 epoch-run payments: 64 sets × 128 invoices, verified from NetSettled events (ONCHAIN-EVIDENCE §I). */
export const v4EpochPayments = 8192;
/** V4 epoch-run settlements. */
export const v4EpochSettlements = 64;
/** V4 epoch-run gross (tUSD8 decimal string): 16,385,846 base units. */
export const v4EpochGrossTusd8 = "16.386";
/** V4 epoch-run amount moved (tUSD8 decimal string): 1,088,159 base units (93.4% never moved). */
export const v4EpochNetMovedTusd8 = "1.088";
/** Deployed AevumPayV4 address (block 4,907,796). */
export const v4Address = "0x54f2eef29193f2d0d084e02961ca350fcd96a6a2";
/** Deployed AevumSubscriptions address (block 4,907,800). */
export const subscriptionsAddress = "0x0b28340fb62882cd0724620d4440d20ed2e18ea7";
/** Combined live netting across V2 + V3 + V4 epoch runs. */
export const combinedPayments = v2Payments + epochPayments + v4EpochPayments;
export const combinedSettlements = v2Settlements + epochSettlements + v4EpochSettlements;

/** True once the epoch numbers have been filled in. */
export const hasEpochStats = epochPayments > 0 || epochSettlements > 0;
