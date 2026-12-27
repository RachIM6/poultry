import { describe, expect, it } from "vitest";
import { openingReversalOf } from "@/modules/finance/domain/close";
import {
  batchInProgressValue,
  batchesAtClose,
  confirmBasis,
  currentValue,
  eggsAtClose,
  stockAtCloseValue,
  stocksAtClose,
  stockValueReason,
  suggestedValue,
  yearEndBatches,
  yearEndProvision,
  yearEndStock,
  type BatchAtClose,
  type TypedBasis,
  type ValueBasis,
} from "@/modules/finance/domain/stocks";

const item = (id: string, kind: "feed" | "vaccine" | "litter" | "gas" | "other" | "packaging_lost" | "packaging_returnable", onHand: number) => ({ id, farmId: "f1", kind, name: id, unit: "kg" as const, lot: null, onHand });

describe("stocks at the close (SPEC-finance FC5, FQ20, T108)", () => {
  it("§7 stockAtCloseValue: 98 400 vs 97 300 → 97 300, provision 1 100,00; at cost without a lower current value", () => {
    expect(stockAtCloseValue(9_840_000n, 9_730_000n)).toEqual({ value: 9_730_000n, provision: 110_000n });
    expect(stockAtCloseValue(9_840_000n, null)).toEqual({ value: 9_840_000n, provision: 0n }); // FQ20: cost
    expect(stockAtCloseValue(9_840_000n, 10_000_000n)).toEqual({ value: 9_840_000n, provision: 0n }); // never above cost
  });

  it("values the counted quantity, else the book one, at the day's average cost, half up; lines with nothing to value at, not valued", () => {
    const items = [item("feed", "feed", 3_000_000), item("gas", "gas", 30), item("found", "other", 5), item("none", "litter", 10)];
    const values = new Map([["feed", 1_380_000n], ["gas", 100n], ["found", 0n]]); // 3 t of feed at 4,60 DH/kg; 30 units for 1,00
    const lines = stocksAtClose(items, values, new Map([["feed", 2_950_500], ["gas", 7]]), new Map([["feed", 1_000_000n]]));
    expect(lines.map((l) => [l.id, l.quantity, l.cost, l.value, l.provision])).toEqual([
      ["feed", 2_950_500, 1_357_230n, 1_000_000n, 357_230n], // 2 950,5 kg × 4,60
      ["gas", 7, 23n, 23n, 0n], // 7 × 100 ÷ 30 = 23,33 → 23
      ["found", 5, null, 0n, 0n], // no purchase cost
      ["none", 10, null, 0n, 0n], // never bought
    ]);
    expect(stocksAtClose([item("feed", "feed", 3_000_000)], values, new Map([["feed", 0]]), new Map())[0].cost).toBeNull(); // counted none
  });

  it("posts D 31x / C the matching 6124 leaf per kind, never 6124; the provision D 61961 / C 3912, taken back on 7196 at the opening", () => {
    const lines = stocksAtClose(
      [item("feed", "feed", 1000), item("vaccine", "vaccine", 1000), item("litter", "litter", 1000), item("gas", "gas", 1000), item("other", "other", 1000)],
      new Map([["feed", 9_840_000n], ["vaccine", 50_000n], ["litter", 20_000n], ["gas", 30_000n], ["other", 1_000n]]),
      new Map(),
      new Map([["feed", 9_730_000n]]),
    );
    expect(yearEndStock(lines)).toEqual({
      journal: "OD",
      label: "Stocks de fin d’exercice",
      lines: [
        { account: "3121", debit: 9_890_000n, credit: 0n },
        { account: "31221", debit: 21_000n, credit: 0n },
        { account: "31223", debit: 30_000n, credit: 0n },
        { account: "612412", debit: 0n, credit: 9_890_000n },
        { account: "61242", debit: 0n, credit: 51_000n },
      ],
    });
    const provision = yearEndProvision(lines);
    expect(provision?.lines).toEqual([{ account: "61961", debit: 110_000n, credit: 0n }, { account: "3912", debit: 0n, credit: 110_000n }]);
    expect(openingReversalOf(provision!.lines)).toEqual([{ account: "7196", debit: 0n, credit: 110_000n }, { account: "3912", debit: 110_000n, credit: 0n }]);
    expect(openingReversalOf(yearEndStock(lines)!.lines.slice(0, 1))).toEqual([{ account: "3121", debit: 0n, credit: 9_890_000n }]);
    // PCA accounts in either chart: the close run maps them (FQ29: with the PCA off the vaccine stays on 3121, accounts.test.ts)
    expect(yearEndStock([])).toBeNull();
    expect(yearEndProvision(stocksAtClose([item("feed", "feed", 1)], new Map([["feed", 5n]]), new Map(), new Map()))).toBeNull();
  });
  // T131 (the accountant's opinion of 2026-12-16, CGI art. 10-I-F-2°): a bought stock's provision carries its reason.
  it("T131: a value below cost needs the provision's reason; at or above cost, or none, needs none and keeps none", () => {
    expect(stockValueReason(9_840_000n, 9_730_000n, null)).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" });
    expect(stockValueReason(9_840_000n, 9_730_000n, "Sacs mouillés")).toEqual({ ok: true, value: "Sacs mouillés" });
    expect(stockValueReason(9_840_000n, 9_840_000n, "Sacs mouillés")).toEqual({ ok: true, value: null }); // no provision: not kept
    expect(stockValueReason(9_840_000n, 10_000_000n, null)).toEqual({ ok: true, value: null });
    expect(stockValueReason(9_840_000n, null, "Sacs mouillés")).toEqual({ ok: true, value: null }); // at cost
  });

  it("T131: a line's provision without a reason (typed before T131) is to confirm; with one, or without a provision, it is not", () => {
    const items = [item("feed", "feed", 1000), item("gas", "gas", 1000), item("litter", "litter", 1000)];
    const values = new Map([["feed", 9_840_000n], ["gas", 30_000n], ["litter", 20_000n]]);
    const current = new Map([["feed", 9_730_000n], ["gas", 10_000n], ["litter", 25_000n]]);
    const lines = stocksAtClose(items, values, new Map(), current, new Map([["gas", "Bouteilles percées"]]));
    expect(lines.map((l) => [l.id, l.provision, l.reason, l.toConfirm])).toEqual([
      ["feed", 110_000n, null, true],
      ["gas", 20_000n, "Bouteilles percées", false],
      ["litter", 0n, null, false], // above cost: at cost
    ]);
    expect(stocksAtClose(items, values, new Map(), new Map()).some((l) => l.toConfirm)).toBe(false); // at cost
  });

  // FQ26 (the accountant's opinion of 2026-12-16): packaging in stock by its use, against 61243, reversed at the opening.
  it("posts packaging left at the close on 31231 (lost) or 31232 (recoverable non identifiable) / C 61243", () => {
    const lines = stocksAtClose([item("trays", "packaging_lost", 1000), item("crates", "packaging_returnable", 100)], new Map([["trays", 60_000n], ["crates", 250_000n]]), new Map([["trays", 400]]), new Map());
    const posting = yearEndStock(lines);
    expect(posting?.lines).toEqual([
      { account: "31231", debit: 24_000n, credit: 0n }, // 400 trays counted × 60,00 ÷ 1 000
      { account: "31232", debit: 250_000n, credit: 0n },
      { account: "61243", debit: 0n, credit: 274_000n },
    ]);
    expect(openingReversalOf(posting!.lines)).toEqual([
      { account: "31231", debit: 0n, credit: 24_000n },
      { account: "31232", debit: 0n, credit: 250_000n },
      { account: "61243", debit: 274_000n, credit: 0n },
    ]);
  });
});

describe("batches in progress at the close (SPEC-finance FC4, FQ19, FQ20, T109)", () => {
  // §7.1 C: 10 000 placed, 2 000 sold, 400 dead, 7 600 on hand; 182 400,00 engaged; 2 100 g; 8,50 DH/kg.
  const c = { id: "c", farmId: "f1", houseName: "B1", species: "broiler", onHand: 7600, sold: 2000, costs: { direct: 18_240_000n, depreciation: 0n, indirect: 0n } };
  const weighing = { day: "2025-12-28", count: 50, totalGrams: 105_000 }; // 2 100 g on average
  const sale = { kind: "live" as const, pricePerKgCentimes: 850n, amountCentimes: 0n, birds: 0 };

  it("§7.1 C: 144 400,00 at cost, current value 135 660,00, provision 8 740,00; reversed on 1 January", () => {
    expect(batchInProgressValue(18_240_000n, 7600, 2000, 13_566_000n)).toEqual({ cost: 14_440_000n, provision: 874_000n });
    expect(suggestedValue(7600, weighing, sale)).toBe(13_566_000n); // 15 960 kg × 8,50
    const [line] = batchesAtClose([c], new Map([["c", weighing]]), new Map([["f1:broiler", sale]]), new Map());
    expect(line).toMatchObject({ valued: true, cost: 14_440_000n, unit: "kg", suggested: 13_566_000n, basis: null, confirmed: false, current: 13_566_000n, provision: 874_000n, missing: false, toConfirm: true });
    const entry = yearEndBatches([line]);
    expect(entry).toEqual({ journal: "OD", label: "Encours de production : animaux", lines: [{ account: "31322", debit: 14_440_000n, credit: 0n }, { account: "71311", debit: 0n, credit: 14_440_000n }] });
    const provision = yearEndProvision([], [line]);
    expect(provision?.lines).toEqual([{ account: "61961", debit: 874_000n, credit: 0n }, { account: "3913", debit: 0n, credit: 874_000n }]);
    // FCX5: D 71311 / C 31322 and D 3913 / C 7196.
    expect(openingReversalOf(entry!.lines)).toEqual([{ account: "31322", debit: 0n, credit: 14_440_000n }, { account: "71311", debit: 14_440_000n, credit: 0n }]);
    expect(openingReversalOf(provision!.lines)).toEqual([{ account: "7196", debit: 0n, credit: 874_000n }, { account: "3913", debit: 874_000n, credit: 0n }]);
  });

  it("one provision entry for the stocks and the batches: D 61961 for both, C 3912 and C 3913", () => {
    const stock = stocksAtClose([item("feed", "feed", 1000)], new Map([["feed", 9_840_000n]]), new Map(), new Map([["feed", 9_730_000n]]));
    const [line] = batchesAtClose([c], new Map([["c", weighing]]), new Map([["f1:broiler", sale]]), new Map());
    expect(yearEndProvision(stock, [line])?.lines).toEqual([{ account: "61961", debit: 984_000n, credit: 0n }, { account: "3912", debit: 0n, credit: 110_000n }, { account: "3913", debit: 0n, credit: 874_000n }]);
  });

  it("takes the owner's confirmed basis over the suggested value; a value above cost leaves the batch at cost; a sale by the head needs no weighing", () => {
    const basis = (price: bigint): ValueBasis => ({ id: "v", source: "similar", price, costs: 0n, reason: "cours en baisse", weighing, proofFileId: null });
    const typed = (price: bigint) => batchesAtClose([c], new Map([["c", weighing]]), new Map([["f1:broiler", sale]]), new Map([["c", basis(price)]]))[0];
    expect(typed(800n)).toMatchObject({ confirmed: true, current: 12_768_000n, provision: 1_672_000n, toConfirm: false }); // 15 960 kg × 8,00
    expect(typed(1000n)).toMatchObject({ provision: 0n, toConfirm: false });
    expect(suggestedValue(7600, null, { kind: "perHead", pricePerKgCentimes: 0n, amountCentimes: 300_000n, birds: 100 })).toBe(22_800_000n); // 30,00 a head
    expect(suggestedValue(7600, null, sale)).toBeNull(); // by the kg, no weighing
    expect(suggestedValue(7600, weighing, null)).toBeNull(); // no sale
  });

  it("requires a value for a batch with no weighing or no sale; lists pullets and layers, not valued (FQ7)", () => {
    const lines = batchesAtClose(
      [c, { ...c, id: "p", species: "pullet" }, { ...c, id: "l", species: "layer" }, { ...c, id: "t", species: "turkey" }],
      new Map(),
      new Map([["f1:broiler", sale]]),
      new Map(),
    );
    expect(lines.map((l) => [l.id, l.valued, l.cost, l.unit, l.current, l.missing])).toEqual([
      ["c", true, 14_440_000n, "head", null, true], // sold by the kg, never weighed: no price per head to suggest
      ["p", false, 0n, "head", null, false],
      ["l", false, 0n, "head", null, false],
      ["t", true, 14_440_000n, "head", null, true], // no turkey sold on the farm
    ]);
    expect(yearEndBatches(lines)?.lines[0]).toEqual({ account: "31322", debit: 28_880_000n, credit: 0n }); // pullets and layers left out
    expect(batchInProgressValue(18_240_000n, 0, 2000, null)).toEqual({ cost: 0n, provision: 0n }); // all sold: nothing in progress
    expect(batchesAtClose([{ ...c, onHand: 0 }], new Map(), new Map(), new Map())[0].missing).toBe(false);
    expect(yearEndBatches([])).toBeNull();
  });
});

describe("a batch's current value at the close: price source, point-of-sale costs, justification (SPEC-finance FC4, FQ20, §7.1 M, T130)", () => {
  // §7.1 M: fixture C, per head (2 000 sold without a weight): 144 400,00 at cost, 7 600 on hand, weighed at 2 100 g
  // (105 000 g for 50) on 28 Dec, the farm's last sale 8,50 DH/kg on 10 Dec.
  const c = { id: "c", farmId: "f1", houseName: "B1", species: "broiler", onHand: 7600, sold: 2000, costs: { direct: 18_240_000n, depreciation: 0n, indirect: 0n } };
  const weighing = { day: "2025-12-28", count: 50, totalGrams: 105_000 };
  const sale = { kind: "live" as const, pricePerKgCentimes: 850n, amountCentimes: 0n, birds: 0, day: "2025-12-10" };
  const lineOf = (basis?: ValueBasis, w = weighing, s: typeof sale | { kind: "perHead"; pricePerKgCentimes: bigint; amountCentimes: bigint; birds: number; day: string } = sale): BatchAtClose =>
    batchesAtClose([c], new Map([["c", w]]), new Map([["f1:broiler", s]]), new Map(basis ? [["c", basis]] : []))[0];
  const confirm = (typed: Partial<TypedBasis>, line = lineOf()) => confirmBasis(line, { source: "lastSale", price: null, costs: 0n, reason: null, ...typed });
  /** The basis the owner saves, as the close reads it back. */
  const saved = (typed: Partial<TypedBasis>, line = lineOf()): ValueBasis => {
    const b = confirm(typed, line);
    if (!b.ok || !b.value) throw new Error(JSON.stringify(b));
    return { id: "v", proofFileId: null, ...b.value };
  };

  it("§7.1 M 1: the suggestion is the last sale price, labelled so, never confirmed by itself: its provision is refused until confirmed", () => {
    const line = lineOf();
    expect(line).toMatchObject({ unit: "kg", weighing, lastSale: { price: 850n, day: "2025-12-10" }, suggested: 13_566_000n, current: 13_566_000n, confirmed: false, provision: 874_000n, toConfirm: true, missing: false });
  });

  it("§7.1 M 2: the last sale price confirmed, 2 000,00 of point-of-sale costs: 133 660,00, provision 10 740,00, with its reason", () => {
    expect(currentValue(7600, weighing, 850n, 200_000n)).toBe(13_366_000n);
    expect(confirm({ costs: 200_000n })).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" });
    const basis = saved({ costs: 200_000n, reason: "Prix du vif en baisse en décembre" });
    expect(basis).toMatchObject({ source: "lastSale", price: 850n, costs: 200_000n, weighing }); // the weighing kept with the figures
    expect(lineOf(basis)).toMatchObject({ confirmed: true, current: 13_366_000n, provision: 1_074_000n, toConfirm: false });
    expect(yearEndProvision([], [lineOf(basis)])?.lines).toEqual([{ account: "61961", debit: 1_074_000n, credit: 0n }, { account: "3913", debit: 0n, credit: 1_074_000n }]);
    // the last sale price is the sale's: the field left empty or equal, never another price
    expect(confirm({ price: 850n, costs: 200_000n, reason: "x" })).toMatchObject({ ok: true });
    expect(confirm({ price: 900n, costs: 200_000n, reason: "x" })).toEqual({ ok: false, error: "LAST_SALE_PRICE_DIFFERS" });
  });

  it("§7.1 M 3: a published market price, 9,20 DH/kg, takes precedence: 146 832,00 − 2 000,00 = 144 832,00, above cost, so no provision and no reason needed", () => {
    expect(currentValue(7600, weighing, 920n, 200_000n)).toBe(14_483_200n);
    const basis = saved({ source: "market", price: 920n, costs: 200_000n });
    expect(basis.reason).toBeNull();
    expect(lineOf(basis)).toMatchObject({ confirmed: true, current: 14_483_200n, provision: 0n, toConfirm: false });
    expect(confirm({ source: "market", price: null })).toEqual({ ok: false, error: "INVALID_INPUT" }); // typed, never invented
    expect(confirm({ source: "market", price: 0n })).toEqual({ ok: false, error: "INVALID_INPUT" });
  });

  it("§7.1 M 4: similar assets or a sector reference, 8,00 DH/kg: 127 680,00 − 2 000,00 = 125 680,00, provision 18 720,00", () => {
    const basis = saved({ source: "similar", price: 800n, costs: 200_000n, reason: "Référence du secteur, cours en baisse" });
    expect(lineOf(basis)).toMatchObject({ current: 12_568_000n, provision: 1_872_000n, toConfirm: false });
    // confirmed without the reason (the cost rose since): the run refuses the provision
    expect(lineOf({ ...basis, reason: null })).toMatchObject({ confirmed: true, provision: 1_872_000n, toConfirm: true });
  });

  it("§7.1 M 5: point-of-sale costs above the value bring it to 0, never below: the whole cost provisioned", () => {
    expect(currentValue(7600, weighing, 850n, 14_000_000n)).toBe(0n);
    const basis = saved({ costs: 14_000_000n, reason: "Commissions et droits de marché supérieurs au prix" });
    expect(lineOf(basis)).toMatchObject({ current: 0n, provision: 14_440_000n, toConfirm: false });
    expect(stockAtCloseValue(14_440_000n, 0n)).toEqual({ value: 0n, provision: 14_440_000n }); // the provision rule unchanged
  });

  it("§7.1 M 6: a type sold by the head is valued per head, without a weighing: 7 600 × 30,00 = 228 000,00, no provision", () => {
    const byHead = { kind: "perHead" as const, pricePerKgCentimes: 0n, amountCentimes: 300_000n, birds: 100, day: "2025-12-10" };
    const line = lineOf(undefined, weighing, byHead);
    expect(line).toMatchObject({ unit: "head", lastSale: { price: 3000n }, suggested: 22_800_000n, provision: 0n, toConfirm: false });
    expect(saved({}, line).weighing).toBeNull(); // no weighing kept for a price per head
  });

  it("§7.1 M 7: a weighing recorded after the confirmation puts the batch back on the suggestion, to confirm again", () => {
    const basis = saved({ costs: 200_000n, reason: "Prix du vif en baisse" });
    const later = { day: "2025-12-30", count: 50, totalGrams: 100_000 }; // 2 000 g
    expect(lineOf(basis, later)).toMatchObject({ confirmed: false, current: 12_920_000n, provision: 1_520_000n, toConfirm: true }); // 15 200 kg × 8,50
    // so does a newer sale at another price, for the last sale price
    expect(lineOf(basis, weighing, { ...sale, pricePerKgCentimes: 800n })).toMatchObject({ confirmed: false, toConfirm: true });
    // no source: back to the suggestion
    expect(confirm({ source: null })).toEqual({ ok: true, value: null });
  });
});

describe("eggs at the close (SPEC-finance FC5, FQ18, T113)", () => {
  const stock = [{ farmId: "f1", eggs: 12_000 }, { farmId: "f2", eggs: 3_000 }, { farmId: "f3", eggs: 500 }];
  it("values the counted eggs, else the book ones, × the owner's value per egg; requires a value, not for eggs counted 0", () => {
    const eggs = eggsAtClose(stock, new Map([["f1", 11_800], ["f3", 0]]), new Map([["f1", 95n]]));
    expect(eggs.map((e) => [e.farmId, e.quantity, e.value, e.missing])).toEqual([["f1", 11_800, 1_121_000n, false], ["f2", 3_000, 0n, true], ["f3", 0, 0n, false]]);
    expect(yearEndStock([], eggs)?.lines).toEqual([{ account: "3152", debit: 1_121_000n, credit: 0n }, { account: "71321", debit: 0n, credit: 1_121_000n }]);
    expect(openingReversalOf(yearEndStock([], eggs)!.lines)).toEqual([{ account: "3152", debit: 0n, credit: 1_121_000n }, { account: "71321", debit: 1_121_000n, credit: 0n }]);
  });
  it("posts the eggs with the PCA off too, and needs their value then (FQ25: 3152 lands on 3151, accounts.test.ts)", () => {
    const eggs = eggsAtClose(stock, new Map(), new Map([["f1", 95n]]));
    expect(eggs.map((e) => [e.posted, e.value, e.missing])).toEqual([[true, 1_140_000n, false], [true, 0n, true], [true, 0n, true]]);
    expect(yearEndStock([], eggs)?.lines).toEqual([{ account: "3152", debit: 1_140_000n, credit: 0n }, { account: "71321", debit: 0n, credit: 1_140_000n }]);
  });
});
