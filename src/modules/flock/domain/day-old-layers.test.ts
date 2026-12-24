import { describe, expect, it } from "vitest";
import { dayOldLayers } from "@/modules/flock/domain/day-old-layers";

// SPEC-finance §9 "T125": the placement form warns on a layer batch of day-old chicks.
describe("day-old chicks placed as layers (T125)", () => {
  it("warns on a layer batch placed at age 0 only: the age typed decides, no threshold", () => {
    expect(dayOldLayers("layer", 0)).toBe(true);
    expect(dayOldLayers("layer", 7)).toBe(false); // one week old: the owner says they arrive older
    expect(dayOldLayers("layer", 126)).toBe(false); // point-of-lay hens at 18 weeks
    expect(dayOldLayers("pullet", 0)).toBe(false); // the right path: pullets, then the transfer to lay
    expect(dayOldLayers("broiler", 0)).toBe(false);
  });
});
