// SPEC S1: what a stock item is. Its own file, out of stock.ts, which ships with /batches (SPEC §9.3).
// Packaging by its use (SPEC-finance FQ26): sold with the product, or taken back from the buyer (not identifiable one by one).
export const ITEM_KINDS = ["feed", "vaccine", "medicine", "litter", "gas", "other", "packaging_lost", "packaging_returnable"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
