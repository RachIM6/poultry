import { describe, expect, it } from "vitest";
import { exemptionStatus, thresholdOn, thresholdUsage, type Threshold, type YearSales } from "@/modules/finance/domain/threshold";

describe("5 M DH tracker (SPEC-finance FN17, §7)", () => {
  it("4 260 450 booked + 690 000 planned → 4 950 450; 99 %, with the alert", () => {
    expect(thresholdUsage(426_045_000n, 69_000_000n, 500_000_000n)).toEqual({ totalCentimes: 495_045_000n, percent: 99n, alert: true, over: false });
  });

  it("alerts from 90 %, and says when the threshold is reached", () => {
    expect(thresholdUsage(449_999_999n, 0n, 500_000_000n)).toMatchObject({ percent: 89n, alert: false });
    expect(thresholdUsage(450_000_000n, 0n, 500_000_000n)).toMatchObject({ percent: 90n, alert: true });
    expect(thresholdUsage(500_000_000n, 1n, 500_000_000n)).toMatchObject({ percent: 100n, over: true });
  });

  it("takes the threshold in force on the day: a new law adds an entry", () => {
    const list: Threshold[] = [
      { validFrom: "2026-01-01", centimes: 500_000_000n, ruleFr: "a", ruleAr: "a", source: "x" },
      { validFrom: "2028-01-01", centimes: 600_000_000n, ruleFr: "b", ruleAr: "b", source: "y" },
    ];
    expect(thresholdOn("2025-12-31", list)).toBeNull();
    expect(thresholdOn("2027-06-30", list)?.centimes).toBe(500_000_000n);
    expect(thresholdOn("2028-01-01", list)?.centimes).toBe(600_000_000n);
    expect(thresholdOn("2026-11-15")?.centimes).toBe(500_000_000n); // the configured one
  });

  it("applies to every farm since 1 January 2020 (FQ5): a fiscal year July 2025 – June 2026 has it", () => {
    expect(thresholdOn("2019-12-31")).toBeNull();
    expect(thresholdOn("2020-01-01")?.centimes).toBe(500_000_000n);
    expect(thresholdOn("2025-07-01")?.centimes).toBe(500_000_000n);
  });
});

describe("tax status of a fiscal year, the three-year rule (SPEC-finance FN17, §9 FQ5)", () => {
  const T = 500_000_000n;
  const UNDER = 400_000_000n;
  const OVER = 510_000_000n;
  /** Each year's status from the realised sales of the years so far, oldest first. */
  const statuses = (sales: bigint[]) =>
    sales.map((s, i) => {
      const previous: YearSales[] = sales.slice(0, i).reverse().map((centimes) => ({ centimes, complete: true }));
      const r = exemptionStatus(s, previous, T);
      return r.exempt ? "exempt" : `taxable ${r.waitYears}`;
    });

  it("never over: exempt every year", () => {
    expect(statuses([UNDER, UNDER, UNDER, UNDER])).toEqual(["exempt", "exempt", "exempt", "exempt"]);
  });

  it("the first year over is taxable, the exemption at the earliest four years later", () => {
    expect(exemptionStatus(OVER, [], T)).toEqual({ over: true, exempt: false, waitYears: 4, assumed: false });
  });

  it("under again for 1, 2 and 3 years stays taxable; the 4th year under is exempt", () => {
    expect(statuses([UNDER, OVER, UNDER, UNDER, UNDER, UNDER, UNDER])).toEqual(["exempt", "taxable 4", "taxable 3", "taxable 2", "taxable 1", "exempt", "exempt"]);
  });

  it("exactly 5 000 000,00 is not exempt; 4 999 999,99 is", () => {
    expect(exemptionStatus(500_000_000n, [], T)).toMatchObject({ over: true, exempt: false });
    expect(exemptionStatus(499_999_999n, [], T)).toMatchObject({ over: false, exempt: true });
    expect(statuses([500_000_000n, UNDER, UNDER, UNDER, UNDER])).toEqual(["taxable 4", "taxable 3", "taxable 2", "taxable 1", "exempt"]);
  });

  it("over again during the three years restarts the count", () => {
    expect(statuses([OVER, UNDER, OVER, UNDER, UNDER, UNDER, UNDER])).toEqual(["taxable 4", "taxable 3", "taxable 4", "taxable 3", "taxable 2", "taxable 1", "exempt"]);
  });

  it("counts a year the books don't fully cover as what they hold, and says the answer rests on it", () => {
    const partial = { centimes: 100_000_000n, complete: false };
    const full = { centimes: UNDER, complete: true };
    expect(exemptionStatus(UNDER, [full, partial, full], T)).toEqual({ over: false, exempt: true, waitYears: 0, assumed: true });
    expect(exemptionStatus(UNDER, [], T)).toMatchObject({ exempt: true, assumed: true }); // no earlier year in the books
    // what the books hold already reaches the threshold: over, whatever is missing
    expect(exemptionStatus(UNDER, [{ centimes: OVER, complete: false }, full, full], T)).toEqual({ over: false, exempt: false, waitYears: 3, assumed: false });
    // a year older than the last one over doesn't change the answer
    expect(exemptionStatus(UNDER, [full, { centimes: OVER, complete: true }, partial], T)).toMatchObject({ waitYears: 2, assumed: false });
    expect(exemptionStatus(OVER, [partial], T)).toMatchObject({ over: true, assumed: false });
  });
});
