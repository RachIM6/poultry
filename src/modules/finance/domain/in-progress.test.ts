import { describe, expect, it } from "vitest";
import { openingReversalOf } from "@/modules/finance/domain/close";
import { carried, exceptionalCost, shareWithoutVat, splitOf, type ExceptionalDay } from "@/modules/finance/domain/in-progress";
import { batchesAtClose, yearEndBatches, yearEndProvision } from "@/modules/finance/domain/stocks";

// SPEC-finance §7.1 L (FC4, FQ19; T129, the accountant's opinion of 2026-12-16). Test inputs. A VAT-registered entity; a
// broiler batch placed on 1 Nov 2025: 10 000 chicks at 6,00 + 6 000,00 of VAT typed on the placement; 30 t of feed bought
// for 158 400,00 with 14 400,00 of VAT, 25 t eaten (12,5 t on 20 Nov, 12,5 t on 20 Dec); 2 640,00 of vet fees with
// 240,00 of VAT on 15 Dec; 1 320,00 of electricity with 220,00 of VAT shared over December with the pullets of B2 (660,00
// each). 400 dead on 20 Nov (normal), 1 000 on 5 Dec flagged exceptional (an epidemic), 2 000 sold on 10 Dec for
// 4 000 kg, 6 600 on hand on 31 Dec, weighed at 2 100 g on 28 Dec; the farm's last price 8,50 DH/kg.
const weighing = { day: "2025-12-28", count: 50, totalGrams: 105_000 }; // 2 100 g
const sale = { kind: "live" as const, pricePerKgCentimes: 850n, amountCentimes: 0n, birds: 0 };
const gross = { chicks: 6_600_000n, feed: 13_200_000n, vet: 264_000n, electricity: 66_000n }; // 201 300,00
const net = { chicks: 6_000_000n, feed: 12_000_000n, vet: 240_000n, electricity: 55_000n }; // 182 950,00
const total = (c: Record<string, bigint>) => Object.values(c).reduce((s, x) => s + x, 0n);
const epidemic = (engaged: bigint): ExceptionalDay => ({ day: "2025-12-05", dead: 1000, onHand: 8600, sold: { birds: 0, grams: null }, weighing: null, engaged });
const line = (engaged: bigint, more: { soldGrams?: number | null; exceptional?: ExceptionalDay[] } = {}) =>
  batchesAtClose([{ id: "l", farmId: "F", houseName: "B1", species: "broiler", onHand: 6600, sold: 2000, costs: { direct: engaged, depreciation: 0n, indirect: 0n }, ...more }], new Map([["l", weighing]]), new Map([["F:broiler", sale]]), new Map())[0];

describe("a batch in progress at the close, the accountant's opinion of 2026-12-16 (SPEC-finance FC4, FQ19, T129)", () => {
  it("§7.1 L 1: before T129, VAT included, per head, the epidemic carried by the survivors: 201 300,00 × 6 600 ÷ 8 600 = 154 486,05", () => {
    expect(total(gross)).toBe(20_130_000n);
    expect(line(20_130_000n)).toMatchObject({ split: "noSaleWeight", excluded: 0n, cost: 15_448_605n }); // 15 448 604,65 centimes
  });

  it("§7.1 L 2: net of the VAT a registered entity recovers, a shared expense's part in its proportion: 182 950,00 engaged", () => {
    expect(shareWithoutVat(66_000n, 132_000n, 22_000n)).toBe(55_000n); // 660,00 × 1 100,00 ÷ 1 320,00
    expect(shareWithoutVat(66_000n, 132_000n, 0n)).toBe(66_000n); // no VAT on it
    expect(shareWithoutVat(1n, 3n, 1n)).toBe(1n); // 0,666… half up
    expect(gross.chicks - 600_000n).toBe(net.chicks);
    expect(gross.vet - 24_000n).toBe(net.vet);
    expect((15_840_000n - 1_440_000n) * 25n / 30n).toBe(net.feed); // the purchase net of its VAT, 25 t of 30 t
    expect(total(net)).toBe(18_295_000n);
    expect(line(18_295_000n)).toMatchObject({ cost: 14_040_349n }); // per head: 14 040 348,84 centimes
  });

  it("§7.1 L 3: the epidemic's 1 000 dead leave out what they carried on 5 Dec: 120 000,00 × 1 000 ÷ 9 600 = 12 500,00", () => {
    // by 5 Dec: the chicks 60 000,00 and the 12,5 t eaten on 20 Nov, 60 000,00 (net); 8 600 left that evening, none sold
    expect(exceptionalCost([epidemic(12_000_000n)])).toBe(1_250_000n);
    expect(splitOf({ birds: 0, grams: null }, null)).toBe("head");
    // not registered: (66 000,00 + 66 000,00) × 1 000 ÷ 9 600 = 13 750,00, the rest per head
    expect(line(20_130_000n, { exceptional: [epidemic(13_200_000n)] })).toMatchObject({ excluded: 1_375_000n, exceptionalDead: 1000, cost: 14_393_372n });
    expect(line(20_130_000n)).toMatchObject({ excluded: 0n, exceptionalDead: 0 }); // normal mortality: carried by the survivors
  });

  it("§7.1 L 4: part sold, so by weight: 6 600 × 2 100 g = 13 860 kg present against 4 000 kg sold", () => {
    expect(splitOf({ birds: 2000, grams: 4_000_000 }, weighing)).toBe("weight");
    expect(line(20_130_000n, { soldGrams: 4_000_000 })).toMatchObject({ split: "weight", cost: 15_621_601n }); // 201 300,00 × 13 860 ÷ 17 860
    // per head for want of a weighing of the present birds or of a sale's weight, and nothing sold: all to the present
    expect(splitOf({ birds: 2000, grams: 4_000_000 }, null)).toBe("noWeighing");
    expect(splitOf({ birds: 2000, grams: null }, weighing)).toBe("noSaleWeight");
    expect(carried(20_130_000n, 6600, 6600, { birds: 2000, grams: 4_000_000 }, null)).toBe(15_448_605n);
    expect(carried(20_130_000n, 6600, 6600, { birds: 0, grams: null }, weighing)).toBe(20_130_000n);
  });

  it("§7.1 L 5: the three together: (182 950,00 − 12 500,00) × 13 860 ÷ 17 860 = 132 275,31; provision 14 465,31; reversed on 1 January", () => {
    const [l] = [line(18_295_000n, { soldGrams: 4_000_000, exceptional: [epidemic(12_000_000n)] })];
    expect(l).toMatchObject({ engaged: 18_295_000n, excluded: 1_250_000n, exceptionalDead: 1000, split: "weight", cost: 13_227_531n, suggested: 11_781_000n, provision: 1_446_531n }); // 13 227 530,80 centimes
    const entry = yearEndBatches([l])!;
    expect(entry.lines).toEqual([{ account: "31322", debit: 13_227_531n, credit: 0n }, { account: "71311", debit: 0n, credit: 13_227_531n }]); // the same accounts, a new amount
    expect(yearEndProvision([], [l])?.lines).toEqual([{ account: "61961", debit: 1_446_531n, credit: 0n }, { account: "3913", debit: 0n, credit: 1_446_531n }]);
    expect(openingReversalOf(entry.lines)).toEqual([{ account: "31322", debit: 0n, credit: 13_227_531n }, { account: "71311", debit: 13_227_531n, credit: 0n }]);
  });

  it("§7.1 L 6: an exceptional mortality after a sale takes the day's split: by weight on 20 Dec at 1 900 g, 18 793,93", () => {
    // by 20 Dec: 60 000,00 + 120 000,00 + 2 400,00; 6 600 left that evening, 2 000 sold (4 000 kg), weighed at 1 900 g on 18 Dec
    const late: ExceptionalDay = { day: "2025-12-20", dead: 1000, onHand: 6600, sold: { birds: 2000, grams: 4_000_000 }, weighing: { count: 50, totalGrams: 95_000 }, engaged: 18_240_000n };
    expect(exceptionalCost([late])).toBe(1_879_393n); // 182 400,00 × 1 000 × 95 000 ÷ (7 600 × 95 000 + 4 000 000 × 50) = 1 879 392,62 centimes
    expect(line(18_295_000n, { soldGrams: 4_000_000, exceptional: [late] }).cost).toBe(12_739_099n); // (182 950,00 − 18 793,93) × 13 860 ÷ 17 860
    // two days: the later one shares what the earlier one left
    expect(exceptionalCost([late, epidemic(12_000_000n)])).toBe(1_250_000n + carried(18_240_000n - 1_250_000n, 1000, 7600, late.sold, late.weighing));
    expect(exceptionalCost([])).toBe(0n);
  });
});
