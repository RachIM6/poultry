import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { AccountsFile } from "@/modules/finance/schema";
import { chartOf, leafAccounts } from "@/modules/finance/domain/chart";
import { checkEntry, type Line } from "@/modules/finance/domain/entry";
import { ownYearEndBefore, PRIOR_YEAR, priorYearAccount, priorYearLines } from "@/modules/finance/domain/prior-year";

// SPEC-finance FN5 (T127): a record of a closed fiscal year posted in a later one goes on its poste's "exercices antérieurs" account.
const seed = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
const charts = { cgnc: chartOf(seed.accounts, "cgnc", []), pca: chartOf(seed.accounts, "cgnc", ["pca"]) };
const leaves = { cgnc: new Set(leafAccounts(charts.cgnc).map((a) => a.number)), pca: new Set(leafAccounts(charts.pca).map((a) => a.number)) };
const line = (account: string, debit: bigint, credit: bigint, treasuryId?: string): Line => ({ account, debit, credit, ...(treasuryId ? { treasuryId } : {}) });

describe("prior-year accounts (SPEC-finance FN5, T127)", () => {
  it("takes every account from the seeded CGNC chart: a posting account labelled « des exercices antérieurs », the PCA's 7164 in its own chart", () => {
    for (const target of new Set(Object.values(PRIOR_YEAR).flat())) {
      const chart = target === "7164" ? "pca" : "cgnc";
      expect(leaves[chart].has(target), target).toBe(true);
      expect(charts[chart].get(target)?.label, target).toMatch(/des exercices antérieurs$/);
    }
  });

  it("has a rule for every poste of classes 6 and 7 but 670, 713 and 715, which the CGNC and the PCA give no such account", () => {
    const postes = [...charts.pca.keys()].filter((n) => /^[67]\d\d$/.test(n));
    const ruled = (poste: string) => Object.keys(PRIOR_YEAR).some((k) => k.startsWith(poste) && PRIOR_YEAR[k].length > 0);
    expect(postes.filter((p) => !ruled(p))).toEqual(["670", "713", "715"]);
  });

  it.each([
    // [account, chart, posted on] — purchases, expenses and pay (FN6, FX4, SPEC-m4)
    ["612121", "pca", "6128"], // chicks, a PCA sub-account: its poste 612
    ["612122", "pca", "6128"], // feed
    ["61221", "pca", "6128"],
    ["612512", "pca", "6128"], // electricity
    ["6121", "cgnc", "6128"], // feed with the PCA off
    ["6134", "pca", "6148"], // insurance: 613/614 is one poste in the CGNC
    ["61473", "pca", "6148"], // bank fees
    ["61711", "pca", "6178"], // salaries
    ["61713", "pca", "6178"], // an employee's home consumption (FC7)
    ["61741", "pca", "6178"],
    // sales (FN6, FC6)
    ["712121", "pca", "7128"], // birds
    ["71213", "pca", "7128"], // eggs
    ["7121", "cgnc", "7128"],
    ["7187", "pca", "7188"], // culled hens, classic method
    ["71431", "pca", "7148"], // pullets capitalised at the transfer to lay
    // 716: the PCA's own account, else the CGNC's
    ["7161", "pca", "7164"],
    ["7161", "cgnc", "7168"],
    // 6198 and 7198 are subdivided
    ["61933", "cgnc", "61981"],
    ["61961", "cgnc", "61984"],
    ["7193", "cgnc", "71981"],
    ["7196", "cgnc", "71984"],
    // kept: no "exercices antérieurs" account for them
    ["7140", "pca", "7140"], // home consumption: 7148 is for fixed assets
    ["6129", "cgnc", "6129"], // rabais: 61298 isn't seeded
    ["7129", "cgnc", "7129"],
    ["61242", "cgnc", "61242"], // variation of stock
    ["71311", "cgnc", "71311"],
    ["7397", "cgnc", "7397"], // transfer of charges
    ["6701", "cgnc", "6701"],
    // already a prior-year account: a reversal mirrors it
    ["7128", "pca", "7128"],
    ["7168", "pca", "7168"],
    ["61981", "cgnc", "61981"],
    // the balance sheet never moves
    ["3421", "pca", "3421"],
    ["4411", "pca", "4411"],
    ["5161", "pca", "5161"],
    ["23711", "pca", "23711"],
  ] as const)("%s (%s) → %s", (account, chart, expected) => {
    expect(priorYearAccount(account, leaves[chart])).toBe(expected);
  });

  it("keeps the amounts, the sides, the balance-sheet lines and the cash box tag: the entry stays balanced", () => {
    const sale = [line("3421", 290_000n, 0n), line("712121", 0n, 290_000n), line("5161", 100_000n, 0n, "box-1"), line("3421", 0n, 100_000n)];
    const posted = priorYearLines(sale, charts.pca);
    expect(posted).toEqual([line("3421", 290_000n, 0n), line("7128", 0n, 290_000n), line("5161", 100_000n, 0n, "box-1"), line("3421", 0n, 100_000n)]);
    expect(checkEntry(posted, charts.pca)).toEqual({ ok: true, value: undefined });
    expect(checkEntry(priorYearLines([line("612122", 450_000n, 0n), line("4411", 0n, 450_000n)], charts.cgnc), charts.cgnc)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ["2025-12-20", "2026-01-01", 1, "2025-12-31"], // moved into the next fiscal year
    ["2026-03-10", "2026-04-01", 1, null], // moved inside its own year
    ["2026-03-10", "2026-03-10", 1, null], // not moved
    ["2026-06-20", "2026-07-01", 7, "2026-06-30"], // a fiscal year starting in July
    ["2026-07-02", "2026-08-01", 7, null],
  ] as const)("a record of %s posted on %s (year from month %i) left its year ending %s", (own, day, start, expected) => {
    expect(ownYearEndBefore(own as FarmDay, day as FarmDay, start)).toBe(expected);
  });
});
