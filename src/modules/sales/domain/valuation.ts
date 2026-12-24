// SPEC-finance FC7, FQ21, FQ31 (the accountant's opinion of 2026-12-16): a home consumption is never valued at zero.
// Pure, and its own file: the batch screen ships `toValue` alone (/batches' budget).

/**
 * The unit price of a home consumption: the one typed (by an owner or a manager, I5), else the farm's last sale price
 * of the product (FQ21's default), else null: the farm never sold it and no price was typed, so it waits « à valoriser »
 * (FQ31). A typed 0 counts as none: the value must not be zero.
 */
export const consumptionPrice = (typed: bigint | null, lastSale: bigint | undefined): bigint | null => (typed !== null && typed > 0n ? typed : (lastSale ?? null));

/**
 * FQ31: a home consumption still worth nothing, « à valoriser »: not posted, listed for an owner or a manager to type its
 * price, and its fiscal year can't close until then. A worker's copy carries no amount (I5): never show them this.
 */
export const toValue = (s: { takenBy?: string | null; amountCentimes?: bigint | string }) => !!s.takenBy && BigInt(s.amountCentimes ?? 0) <= 0n;
