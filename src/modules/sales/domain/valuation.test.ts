import { describe, expect, it } from "vitest";
import { consumptionPrice, toValue } from "@/modules/sales/domain/valuation";

describe("home consumption value (SPEC-finance FC7, FQ21, FQ31: the accountant's opinion of 2026-12-16)", () => {
  it("takes the farm's last sale price of a product sold before, unless a price is typed", () => {
    expect(consumptionPrice(null, 1500n)).toBe(1500n);
    expect(consumptionPrice(1400n, 1500n)).toBe(1400n);
  });

  it("leaves a product never sold and no price typed without a value: « à valoriser », never 0", () => {
    expect(consumptionPrice(null, undefined)).toBeNull();
    expect(consumptionPrice(0n, undefined)).toBeNull(); // a typed 0 is no price
    expect(consumptionPrice(0n, 1500n)).toBe(1500n);
  });

  it("values a never-sold product at the price typed", () => {
    expect(consumptionPrice(2500n, undefined)).toBe(2500n);
  });

  it("flags a home consumption worth nothing, never a sale", () => {
    expect(toValue({ takenBy: "employee", amountCentimes: 0n })).toBe(true);
    expect(toValue({ takenBy: "employee", amountCentimes: "0" })).toBe(true);
    expect(toValue({ takenBy: "employee" })).toBe(true); // the phone's copy before its price
    expect(toValue({ takenBy: "employee", amountCentimes: "30000" })).toBe(false);
    expect(toValue({ takenBy: null, amountCentimes: "0" })).toBe(false);
    expect(toValue({ amountCentimes: 0n })).toBe(false);
  });
});
