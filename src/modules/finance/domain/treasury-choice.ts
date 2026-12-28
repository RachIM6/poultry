import type { TreasuryKind } from "@/modules/finance/domain/treasury";

// SPEC-finance §9 "Cash box or bank account on the forms" (T132). Pure, type imports only: the phone's forms read it
// through ../shared.ts, which prisma/seed.ts loads under plain Node.

const KIND: Record<string, TreasuryKind> = { cash: "cash", transfer: "bank", bank: "bank" };

/**
 * The kind of account a form's payment method moves money on (FN6), or null when it moves none there: credit, a bill,
 * a cheque received (it waits in the portfolio, 51111). `paidOut`: a cheque issued to a supplier leaves the bank on its
 * issue day, so it is paid from a bank account.
 */
export const treasuryKindOfMethod = (method: string, paidOut = false): TreasuryKind | null => KIND[method] ?? (paidOut && method === "cheque" ? "bank" : null);

/** The accounts a form offers for that kind: two or more, else none (the default rule applies, as before). */
export const accountsToChoose = <A extends { kind: string }>(accounts: readonly A[], kind: TreasuryKind | null): A[] => {
  const of = kind ? accounts.filter((a) => a.kind === kind) : [];
  return of.length > 1 ? of : [];
};
