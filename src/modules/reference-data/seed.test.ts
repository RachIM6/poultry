import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EggGrade, Product, ProtocolTemplate, Strain } from "./schema";
import { PRODUCTION_TYPES } from "./shared";

// SPEC-m3 §4: reference values come from a named source document, or stay empty. This guards the committed seed.
const seed = (file: string) => JSON.parse(readFileSync(new URL(`../../../prisma/seed/reference/${file}`, import.meta.url), "utf8"));

describe("committed reference seed (SPEC-m3 §4)", () => {
  it("has no egg grade limit (MQ2)", () => {
    const grades = (seed("egg-grades.json") as unknown[]).map((g) => EggGrade.parse(g));
    expect(grades.map((g) => g.label)).toEqual(["S", "M", "L", "XL"]);
    expect(grades.every((g) => g.minGrams === null && g.maxGrams === null)).toBe(true);
  });

  it("has one empty, unreviewed protocol template per production type (MQ3, OQ4)", () => {
    const templates = (seed("protocols.json") as unknown[]).map((t) => ProtocolTemplate.parse(t));
    expect(templates.map((t) => t.productionType).sort()).toEqual([...PRODUCTION_TYPES].sort());
    expect(templates.every((t) => t.items.length === 0 && !t.reviewedByVet)).toBe(true);
  });

  it("has no withdrawal period, for meat or eggs (MQ4)", () => {
    const products = (seed("products.json") as unknown[]).map((p) => Product.parse(p));
    expect(products.every((p) => p.withdrawalDays === null && p.eggWithdrawalDays === null)).toBe(true);
  });

  it("has one strain « non précisée » per production type and, besides, only the strains of the project documents (R5, MQ10)", () => {
    const strains = (seed("strains.json") as unknown[]).map((s) => Strain.parse(s));
    const unspecified = strains.filter((s) => s.id.startsWith("unspecified-"));
    expect(unspecified.flatMap((s) => s.productionTypes).sort()).toEqual([...PRODUCTION_TYPES].sort()); // each type once
    expect(unspecified.filter((s) => s.name !== "Souche non précisée").map((s) => s.name)).toEqual(["Beldi (locale)"]); // beldi is a local bird
    expect(strains.filter((s) => !unspecified.includes(s)).map((s) => s.name).sort()).toEqual(["BUT 6", "Cobb 500", "Lohmann Brown", "Ross 308"]);
  });

  it("offers the five vaccine types of SPEC-m2-compliance CQ9 (S11), and no other vaccine", () => {
    const vaccines = (seed("products.json") as unknown[]).map((p) => Product.parse(p)).filter((p) => p.kind === "vaccine");
    expect(vaccines.map((v) => v.id).sort()).toEqual(["vaccine-avian-influenza-h9n2", "vaccine-gumboro", "vaccine-infectious-bronchitis", "vaccine-marek", "vaccine-newcastle"]);
    expect(vaccines.map((v) => v.nameFr).sort()).toEqual([
      "Vaccin Gumboro",
      "Vaccin bronchite infectieuse",
      "Vaccin influenza aviaire H9N2",
      "Vaccin maladie de Marek",
      "Vaccin maladie de Newcastle",
    ]);
  });

  it("has no curve value (MQ1)", () => {
    for (const dir of ["curves", "laying"]) {
      expect(readdirSync(new URL(`../../../prisma/seed/reference/${dir}/`, import.meta.url)).filter((f) => f.endsWith(".json"))).toEqual([]);
    }
  });
});
