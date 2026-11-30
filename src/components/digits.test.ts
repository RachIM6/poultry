import { describe, expect, it } from "vitest";
import { DIGITS_SCRIPT, toAscii } from "@/components/digits";

describe("toAscii", () => {
  it("turns Arabic-Indic and Persian digits into ASCII", () => {
    expect(toAscii("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(toAscii("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(toAscii("١٢")).toBe("12");
  });
  it("keeps ASCII, mixed text and the decimal comma; the Arabic decimal separator becomes a comma", () => {
    expect(toAscii("12,5")).toBe("12,5");
    expect(toAscii("١٢٫٥")).toBe("12,5");
    expect(toAscii("1 ٢00")).toBe("1 200");
    expect(toAscii("")).toBe("");
  });
  it("is inlined as plain script: the function's own source, which parses", () => {
    expect(DIGITS_SCRIPT).toContain(String(toAscii));
    expect(() => new Function(DIGITS_SCRIPT)).not.toThrow();
  });
});
