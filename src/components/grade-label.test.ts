import { describe, expect, it } from "vitest";
import { gradeLabel, limitsPending } from "@/components/grade-label";
import { translatorFor } from "@/i18n/translator";

// SPEC-m3 R8: the grades' limits are shown once known; none is seeded (MQ2), so these are test values only.
const label = (locale: "fr" | "ar", minGrams: number | null, maxGrams: number | null) => {
  const t = translatorFor(locale);
  return gradeLabel((key, values) => t(key as never, values as never), { label: "M", minGrams, maxGrams });
};

describe("a grade's label with its limits (R8)", () => {
  it("reads both limits, one, or none, in French", () => {
    expect(label("fr", 53, 63)).toBe("M · 53–63 g");
    expect(label("fr", 73, null)).toBe("M · ≥ 73 g");
    expect(label("fr", null, 53)).toBe("M · ≤ 53 g");
    expect(label("fr", null, null)).toBe("M");
  });

  it("keeps the numbers left to right in Arabic, the unit after them", () => {
    expect(label("ar", 53, 63)).toBe("M · \u206653–63\u2069 غ");
    expect(label("ar", 73, null)).toBe("M · \u2066≥ 73\u2069 غ");
    expect(label("ar", null, 53)).toBe("M · \u2066≤ 53\u2069 غ");
    expect(label("ar", null, null)).toBe("M");
  });

  it("asks to confirm the limits while a grade has neither", () => {
    expect(limitsPending([{ label: "S", minGrams: null, maxGrams: 53 }, { label: "M", minGrams: null, maxGrams: null }])).toBe(true);
    expect(limitsPending([{ label: "S", minGrams: null, maxGrams: 53 }, { label: "XL", minGrams: 73, maxGrams: null }])).toBe(false);
    expect(limitsPending([])).toBe(false);
  });
});
