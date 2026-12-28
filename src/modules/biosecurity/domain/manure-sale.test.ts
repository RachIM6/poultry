import { describe, expect, it } from "vitest";
import { manureSale } from "@/modules/biosecurity/domain/manure-sale";

describe("a manure sale's money (SPEC-m2-compliance BS7, T135)", () => {
  const money = { amountCentimes: "150000", paymentMethod: "cash" as const, treasuryId: "box" };

  it("keeps the money of a removal sold, with how it was paid and the account chosen (none: the default)", () => {
    expect(manureSale({ destination: "sold", ...money })).toEqual({ ok: true, value: { destination: "sold", ...money } });
    expect(manureSale({ destination: "sold", amountCentimes: "1", paymentMethod: "transfer" })).toEqual({ ok: true, value: { destination: "sold", amountCentimes: "1", paymentMethod: "transfer", treasuryId: null } });
  });

  it("keeps none on another destination, or on a sale with no amount yet (a worker's)", () => {
    for (const destination of ["stored", "spread", "given"]) expect(manureSale({ destination, ...money })).toEqual({ ok: true, value: { destination } });
    expect(manureSale({ destination: "sold", amountCentimes: null, paymentMethod: "cash", treasuryId: "box" })).toEqual({ ok: true, value: { destination: "sold" } });
    expect(manureSale({ destination: "sold" })).toEqual({ ok: true, value: { destination: "sold" } });
  });

  it("refuses an amount without how it was paid", () => {
    expect(manureSale({ destination: "sold", amountCentimes: "100" })).toEqual({ ok: false, error: "INVALID_INPUT" });
  });
});
