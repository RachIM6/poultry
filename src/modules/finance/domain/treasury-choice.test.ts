import { describe, expect, it } from "vitest";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { postingOf, samePosting } from "@/modules/finance/domain/posting";
import { treasuryKindOfAccount } from "@/modules/finance/domain/treasury";
import { accountsToChoose, treasuryKindOfMethod } from "@/modules/finance/domain/treasury-choice";

// SPEC-finance §9 "Cash box or bank account on the forms" (T132).
const day = "2026-12-20" as FarmDay;
const moneyLine = (p: ReturnType<typeof postingOf>) => p?.lines.find((l) => treasuryKindOfAccount(l.account));

describe("the kind of account a payment method moves (T132)", () => {
  it("matches the account FN6's rules post it on, for every method of the five forms", () => {
    const sale = (method: string) => postingOf({ type: "sale", id: "s", day, amount: 10n, paid: 10n, method });
    const receipt = (method: string) => postingOf({ type: "receipt", id: "r", day, amount: 10n, method });
    const purchase = (method: string) => postingOf({ type: "purchase", id: "p", day, itemKind: "feed", amount: 10n, paid: 10n, method });
    const supplier = (method: string) => postingOf({ type: "supplierPayment", id: "q", day, amount: 10n, method });
    const wages = (from: "cash" | "bank") => postingOf({ type: "wagesPaid", id: "w", day, amount: 10n, from });
    const kindPosted = (p: ReturnType<typeof postingOf>) => (moneyLine(p) ? treasuryKindOfAccount(moneyLine(p)!.account) : null);
    for (const m of ["cash", "transfer", "cheque", "bill", "credit"]) {
      expect([m, treasuryKindOfMethod(m)]).toEqual([m, kindPosted(sale(m))]);
      expect([m, treasuryKindOfMethod(m)]).toEqual([m, kindPosted(receipt(m))]);
    }
    for (const m of ["cash", "transfer", "cheque", "bill"]) {
      expect([m, treasuryKindOfMethod(m, true)]).toEqual([m, kindPosted(purchase(m))]);
      expect([m, treasuryKindOfMethod(m, true)]).toEqual([m, kindPosted(supplier(m))]);
    }
    for (const f of ["cash", "bank"] as const) expect(treasuryKindOfMethod(f, true)).toBe(kindPosted(wages(f)));
  });

  it("offers the accounts of the kind only when there are two or more", () => {
    const accounts = [{ id: "c1", kind: "cash" }, { id: "b1", kind: "bank" }, { id: "b2", kind: "bank" }];
    expect(accountsToChoose(accounts, "bank").map((a) => a.id)).toEqual(["b1", "b2"]);
    expect(accountsToChoose(accounts, "cash")).toEqual([]); // one cash box: the default, no field
    expect(accountsToChoose(accounts, null)).toEqual([]); // credit, a bill: no money moves on an account
    expect(accountsToChoose([], "bank")).toEqual([]);
  });
});

describe("the chosen account on the posted line (T132)", () => {
  it("names it on the cash or bank line only, and names none without a choice", () => {
    const p = postingOf({ type: "sale", id: "s", day, amount: 100n, paid: 40n, method: "transfer", treasuryId: "bank-2" });
    expect(p?.lines.filter((l) => l.treasuryId)).toEqual([{ account: "5141", debit: 40n, credit: 0n, treasuryId: "bank-2" }]);
    expect(postingOf({ type: "sale", id: "s", day, amount: 100n, paid: 40n, method: "transfer" })?.lines.some((l) => "treasuryId" in l)).toBe(false);
    // a bill payable (4415) is no cash or bank line: nothing to name
    expect(postingOf({ type: "supplierPayment", id: "q", day, amount: 10n, method: "bill", treasuryId: "bank-2" })?.lines.some((l) => l.treasuryId)).toBe(false);
  });

  it("tells a new version that moves the line to another account from one that changes nothing", () => {
    const standing = { day, lines: [{ account: "5141", debit: 100n, credit: 0n, treasuryId: "bank-1" }, { account: "3421", debit: 0n, credit: 100n }] };
    const next = (treasuryId?: string) => ({ day, lines: postingOf({ type: "receipt", id: "r", day, amount: 100n, method: "transfer", treasuryId })!.lines });
    expect(samePosting(standing, next("bank-2"))).toBe(false); // moved: reversed and posted again
    expect(samePosting(standing, next("bank-1"))).toBe(true);
    expect(samePosting(standing, next())).toBe(true); // none named: the line stays where it went
  });
});
