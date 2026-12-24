import { describe, expect, it } from "vitest";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { chartOf } from "@/modules/finance/domain/chart";
import { checkEntry, firstOpenMonth, fiscalYearOf, monthOf, monthsBetween, openingLines, reversalOf, type Line } from "@/modules/finance/domain/entry";
import type { AccountRow } from "@/modules/finance/schema";

const acc = (number: string, parent: string | null, chart: "cgnc" | "pca" = "cgnc"): AccountRow => ({ chart, number, label: number, parent, fallback: null });
const chart = chartOf([acc("6", null), acc("61", "6"), acc("6121", "61"), acc("4", null), acc("44", "4"), acc("4411", "44"), acc("612122", "6121", "pca")], "cgnc", []);
const line = (account: string, debit: bigint, credit: bigint): Line => ({ account, debit, credit });

describe("an entry (SPEC-finance FN4)", () => {
  it("accepts a balanced entry on accounts of the chart", () => {
    expect(checkEntry([line("6121", 450_000n, 0n), line("4411", 0n, 450_000n)], chart)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ["unbalanced", [line("6121", 450_000n, 0n), line("4411", 0n, 449_999n)], "UNBALANCED"],
    ["a single line", [line("6121", 0n, 0n)], "TOO_FEW_LINES"],
    ["a line with both sides", [line("6121", 1n, 1n), line("4411", 0n, 0n)], "ONE_SIDE_PER_LINE"],
    ["a line with neither side", [line("6121", 0n, 0n), line("4411", 0n, 0n)], "ONE_SIDE_PER_LINE"],
    ["a negative amount", [line("6121", -5n, 0n), line("4411", 0n, -5n)], "ONE_SIDE_PER_LINE"],
    ["an account outside the chart (PCA off)", [line("612122", 100n, 0n), line("4411", 0n, 100n)], "UNKNOWN_ACCOUNT"],
    ["a class account, not a posting account", [line("6", 100n, 0n), line("4411", 0n, 100n)], "UNKNOWN_ACCOUNT"],
  ] as const)("rejects %s", (_, lines, error) => {
    expect(checkEntry([...lines], chart)).toEqual({ ok: false, error });
  });

  it("accepts the demo farm's sale of 131 856,00 DH: D 3421 / C 712121 (SPEC-finance §7 entryIsBalanced)", () => {
    const sales = [acc("3", null), acc("34", "3"), acc("342", "34"), acc("3421", "342"), acc("7", null), acc("71", "7"), acc("712", "71"), acc("7121", "712"), acc("71212", "7121", "pca"), acc("712121", "71212", "pca")];
    const withPca = chartOf(sales, "cgnc", ["pca"]);
    expect(checkEntry([line("3421", 13_185_600n, 0n), line("712121", 0n, 13_185_600n)], withPca)).toEqual({ ok: true, value: undefined });
  });

  // T128: 6134 has had sub-accounts since; an entry posted on it before can still be reversed, nothing new posts on it.
  it("lets a reversal use the accounts of the entry it reverses, even subdivided since, and nothing else", () => {
    const later = chartOf([acc("6", null), acc("61", "6"), acc("6134", "61"), acc("61348", "6134"), acc("5", null), acc("5161", "5")], "cgnc", []);
    const reversal = [line("6134", 0n, 80_000n), line("5161", 80_000n, 0n)];
    expect(checkEntry(reversal, later, new Set(["6134", "5161"]))).toEqual({ ok: true, value: undefined });
    expect(checkEntry(reversal, later)).toEqual({ ok: false, error: "UNKNOWN_ACCOUNT" }); // a new entry on 6134
    expect(checkEntry(reversal, later, new Set(["6136", "5161"]))).toEqual({ ok: false, error: "UNKNOWN_ACCOUNT" }); // not the reversed entry's account
    expect(checkEntry([line("6", 0n, 80_000n), line("5161", 80_000n, 0n)], later, new Set(["6134", "5161"]))).toEqual({ ok: false, error: "UNKNOWN_ACCOUNT" });
  });

  it("reverses with the sides swapped, same accounts and amounts", () => {
    expect(reversalOf([line("6121", 450_000n, 0n), line("4411", 0n, 450_000n)])).toEqual([line("6121", 0n, 450_000n), line("4411", 450_000n, 0n)]);
  });
});

describe("fiscal years and periods (ADR-010 §1)", () => {
  const d = (s: string) => s as FarmDay;
  it("runs from the start month for twelve months", () => {
    expect(fiscalYearOf(d("2026-11-14"), 1)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(fiscalYearOf(d("2026-03-31"), 4)).toEqual({ from: "2025-04-01", to: "2026-03-31" });
    expect(fiscalYearOf(d("2026-04-01"), 4)).toEqual({ from: "2026-04-01", to: "2027-03-31" });
    expect(fiscalYearOf(d("2024-02-29"), 3)).toEqual({ from: "2023-03-01", to: "2024-02-29" }); // leap year
  });

  it("finds the first month that isn't locked, from a given month on", () => {
    expect(monthOf(d("2026-11-14"))).toBe("2026-11");
    expect(firstOpenMonth("2026-10", new Set(["2026-10", "2026-11"]))).toBe("2026-12");
    expect(firstOpenMonth("2026-12", new Set(["2026-12"]))).toBe("2027-01");
    expect(firstOpenMonth("2026-09", new Set(["2026-10"]))).toBe("2026-09");
  });

  it("lists a fiscal year's twelve months, the periods its close locks (FCX6)", () => {
    expect(monthsBetween(d("2026-01-01"), d("2026-12-31"))).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    const july = fiscalYearOf(d("2026-11-14"), 7);
    expect(monthsBetween(july.from, july.to)).toHaveLength(12);
    expect(monthsBetween(july.from, july.to).slice(5, 8)).toEqual(["2026-12", "2027-01", "2027-02"]);
  });
});

describe("the à-nouveaux entry (SPEC-finance FN3)", () => {
  it("carries classes 1–5 forward and puts the year's result on 1191 or 1199, balanced", () => {
    // Balances = Σdebit − Σcredit of the previous year. Classes 6/7 make a profit of 1 000,00 here.
    const balances = new Map([["5141", 1_000_000n], ["4411", -400_000n], ["6121", 500_000n], ["7121", -1_100_000n]]);
    const lines = openingLines(balances);
    expect(lines).toEqual([line("4411", 0n, 400_000n), line("5141", 1_000_000n, 0n), line("1191", 0n, 600_000n)]);
    expect(lines.reduce((s, l) => s + l.debit - l.credit, 0n)).toBe(0n);
  });

  it("uses 1199 for a loss and skips accounts that ended at zero", () => {
    const lines = openingLines(new Map([["5161", 0n], ["5141", -200_000n], ["6121", 200_000n]]));
    expect(lines).toEqual([line("5141", 0n, 200_000n), line("1199", 200_000n, 0n)]);
  });

  it("has nothing to carry after an empty year", () => {
    expect(openingLines(new Map())).toEqual([]);
  });
});
