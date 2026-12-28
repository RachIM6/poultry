import { fail, ok, type Result } from "@/lib/kernel/result";

// SPEC-m2-compliance BS7, SPEC-finance §9 "Manure sold (T135)": the money of a removal marked `sold`. Received at once
// only, in cash or by transfer: the recipient is free text, not a buyer of `sales`, so no receivable, cheque or bill.

export const MANURE_PAYMENT_METHODS = ["cash", "transfer"] as const;
export type ManurePaymentMethod = (typeof MANURE_PAYMENT_METHODS)[number];

/** The money fields of a removal: dropped from what a role without `money.read` pulls, refused from its pushes (SPEC I5). */
export const MANURE_MONEY = ["amountCentimes", "paymentMethod", "treasuryId"] as const;

type Sale = { destination: string; amountCentimes?: string | null; paymentMethod?: ManurePaymentMethod | null; treasuryId?: string | null };

/**
 * The removal as kept: its money only on a removal `sold` with an amount, and then with how it was paid; any other
 * destination, or no amount, keeps none (a removal changed from `sold` loses its money, and finance reverses its entry).
 * The compliance record (quantity, destination, recipient) never depends on it.
 */
export function manureSale<T extends Sale>(m: T): Result<T, "INVALID_INPUT"> {
  const { amountCentimes, paymentMethod, treasuryId, ...rest } = m;
  if (m.destination !== "sold" || !amountCentimes) return ok(rest as T);
  if (!paymentMethod) return fail("INVALID_INPUT");
  return ok({ ...rest, amountCentimes, paymentMethod, treasuryId: treasuryId ?? null } as T);
}
