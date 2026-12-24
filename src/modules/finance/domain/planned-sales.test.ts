import { describe, expect, it } from "vitest";
import { budgetCash, plainTiming } from "@/modules/finance/domain/budget-cash";
import { plannedBetween } from "@/modules/finance/domain/planned-sales";

describe("planned sales within a fiscal year (SPEC-finance FN17, §9 FQ32)", () => {
  it("counts a sale planned on one day only when that day is in the range", () => {
    expect(plannedBetween(60_000_000n, [[42, 1n]], 42, 0, 41)).toBe(0n);
    expect(plannedBetween(60_000_000n, [[42, 1n]], 42, 0, 42)).toBe(60_000_000n);
    expect(plannedBetween(60_000_000n, [[42, 1n]], 42, 43, 400)).toBe(0n);
  });

  it("splits a spread over the close, the two parts summing to the total", () => {
    const sales: [number, bigint][] = [[38, 1_000n], [40, 1_000n], [45, 1_000n]]; // kg sold by day, a base batch's
    const before = plannedBetween(10_000_000n, sales, 45, 0, 41); // the close 41 days after placement
    const after = plannedBetween(10_000_000n, sales, 45, 42, 400);
    expect([before, after]).toEqual([6_666_667n, 3_333_333n]);
    expect(before + after).toBe(10_000_000n);
  });

  it("clamps days to the batch, puts it all on the last day with no weight, and gives 0 for an empty range", () => {
    expect(plannedBetween(900n, [[-3, 1n], [99, 2n]], 50, 0, 0)).toBe(300n); // -3 → day 0, 99 → day 50
    expect(plannedBetween(900n, [], 50, 0, 49)).toBe(0n);
    expect(plannedBetween(900n, [[10, 0n]], 50, 50, 50)).toBe(900n);
    expect(plannedBetween(900n, [[10, 1n]], 50, 5, 4)).toBe(0n);
  });

  it("matches the budget's weekly cash: what falls in the first weeks is what budgetCash brings in then (weeks 1–5: days 0–34)", () => {
    const inputs = { chicks: 1000n, chickPriceCentimes: 0n, feedGrams: 0n, feedPricePerKgCentimes: 0n, otherCostCentimes: 0n, plannedGrams: 2_000_000n, salePricePerKgCentimes: 1500n };
    const timing = { ...plainTiming(41), sales: [[30, 1n], [41, 2n]] as [number, bigint][] };
    const weeks = budgetCash(inputs, timing).weeks;
    expect(plannedBetween(3_000_000n, timing.sales, 41, 0, 34)).toBe(1_000_000n); // a third, on day 30
    expect(plannedBetween(3_000_000n, timing.sales, 41, 0, 34)).toBe(weeks.slice(0, 5).reduce((s, w) => s + w.inCentimes, 0n));
  });
});
