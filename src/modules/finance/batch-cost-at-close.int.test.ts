import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { batchResults, changeAccountingChoices, closePreview, runClose, saveYearEndCount, saveYearEndValues } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// SPEC-finance FC4, FQ19, §7.1 L (T129; the accountant's opinion of 2026-12-16): a VAT-registered entity's broiler batch
// in progress at the close, net of the VAT it recovers, without the cost of an exceptional mortality, split by weight
// with the birds sold before the close.
const clock = fixedClock("2026-06-15T10:00:00Z");
const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2025-11-05T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: { id: string; type: string; payload: unknown; createdAt: string }[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey.replace("errors.", "") : r.status));
const house = (id: string, farmId: string, name: string) => m("farm-registry.createHouse", { id, farmId, name, areaM2: 1000, capacity: 12000, type: "closed" });
const place = (id: string, houseId: string, species: string, strainId: string, placedOn: string, chicks: number, price: string, vat: string | null) =>
  m("flock.placeBatch", { id, houseId, species, strainId, placedOn, chicksPlaced: chicks, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: price, chickVatCentimes: vat, dayOldWeightGrams: null });
const expense = (day: string, category: string, amount: string, vat: string, more: { batchId?: string; serviceMonth?: string }) =>
  m("finance.recordExpense", { id: uuidv7(), day, category, amountCentimes: amount, vatCentimes: vat, paidFrom: "credit", treasuryId: null, note: null, batchId: more.batchId ?? null, serviceMonth: more.serviceMonth ?? null });

/** Every line posted for a source, its versions and their cancellations: [day, account, debit, credit]. */
async function linesOf(sourceId: string) {
  const ids = (await db.journalEntry.findMany({ where: { sourceModule: "finance", sourceId }, select: { id: true } })).map((e) => e.id);
  const lines = await db.journalLine.findMany({ where: { entry: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] } }, include: { entry: true }, orderBy: [{ entry: { id: "asc" } }, { debitCentimes: "desc" }, { account: "asc" }] });
  return lines.map((l) => [l.entry.day.toISOString().slice(0, 10), l.account, l.debitCentimes, l.creditCentimes]);
}

describe("a batch's cost at the close: exceptional mortality, recoverable VAT, by weight (SPEC-finance FC4, FQ19, T129)", () => {
  let owner: TenantContext, entity: string;
  const ids = { farm: uuidv7(), b1: uuidv7(), b2: uuidv7(), supplier: uuidv7(), feed: uuidv7(), buyer: uuidv7(), broiler: uuidv7(), pullet: uuidv7() };
  const epidemic = (flag: boolean) => m("flock.recordDay", { batchId: ids.broiler, day: "2025-12-05", changes: { deathExceptional: flag } });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.createMany({ data: [{ id: "ross-308", name: "Ross 308" }, { id: "isa-brown", name: "ISA Brown", productionTypes: ["pullet", "layer"] }] });
    owner = await tenant("+212600000001", "Ferme A");
    entity = (await listLegalEntities(owner))[0].id;
    // VAT-registered; FN14 by house m², so the broiler and the pullets share December's electricity in halves.
    const choices = { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1, vatRegistered: true, allocationKey: "houseArea" };
    expect(await changeAccountingChoices(owner, entity, choices)).toMatchObject({ ok: true });

    // §7.1 L: chicks 60 000,00 + 6 000,00 of VAT; 30 t of feed for 158 400,00 with 14 400,00 of VAT, 25 t eaten; vet fees
    // 2 640,00 with 240,00 of VAT; electricity 1 320,00 with 220,00 of VAT shared over December. 400 dead on 20 Nov,
    // 1 000 on 5 Dec (an epidemic), 2 000 sold on 10 Dec for 4 000 kg, weighed at 2 100 g on 28 Dec.
    expect(
      await statuses(
        owner,
        m("farm-registry.createFarm", { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        house(ids.b1, ids.farm, "B1"),
        house(ids.b2, ids.farm, "B2"),
        m("inventory.createSupplier", { id: ids.supplier, name: "Alf", phone: null }),
        m("inventory.createStockItem", { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Croissance", unit: "kg", lot: null, expiresOn: null }),
        m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: ids.feed, day: "2025-10-25", quantity: 30_000_000, unitPriceCentimes: "528", paidCentimes: "0", vatCentimes: "1440000", dueOn: null }),
        m("sales.createBuyer", { id: ids.buyer, name: "Hamid", phone: null, type: "trader" }),
        place(ids.broiler, ids.b1, "broiler", "ross-308", "2025-11-01", 10_000, "600", "600000"),
        place(ids.pullet, ids.b2, "pullet", "isa-brown", "2025-09-01", 5_000, "900", null), // FC6: in the "hens" entry, takes half the electricity
        m("flock.recordDay", { batchId: ids.broiler, day: "2025-11-20", changes: { dead: 400, culled: 0, feed: { stockItemId: ids.feed, grams: 12_500_000 } } }),
        m("flock.recordDay", { batchId: ids.broiler, day: "2025-12-05", changes: { dead: 1000, deathCause: "disease", culled: 0 } }), // as an older phone: no flag
        m("sales.recordSale", { id: uuidv7(), batchId: ids.broiler, buyerId: ids.buyer, day: "2025-12-10", birds: 2000, farmWeightGrams: 4_000_000, buyerWeightGrams: null, pricePerKgCentimes: "850", paymentMethod: "cash", paidCentimes: "3400000", instrument: null }),
        expense("2025-12-15", "vet_fees", "264000", "24000", { batchId: ids.broiler }),
        m("flock.recordDay", { batchId: ids.broiler, day: "2025-12-20", changes: { dead: 0, culled: 0, feed: { stockItemId: ids.feed, grams: 12_500_000 } } }),
        m("flock.recordWeighing", { id: uuidv7(), batchId: ids.broiler, day: "2025-12-28", sample: { totalGrams: 105_000, count: 50 } }),
        expense("2025-12-31", "electricity", "132000", "22000", { serviceMonth: "2025-12" }),
      ),
    ).toEqual(Array(16).fill("applied"));
    expect(await saveYearEndCount(owner, { year: 2025, counts: { [ids.broiler]: "6 600" } })).toEqual({ ok: true, value: 1 });
  }, 60_000);

  it("a worker records deaths as before but never flags them exceptional; an owner or a manager does", async () => {
    const worker = { ...owner, role: "worker" as const };
    expect(await statuses(worker, epidemic(true), epidemic(false))).toEqual(["FORBIDDEN", "FORBIDDEN"]);
    expect(await statuses(worker, m("flock.recordDay", { batchId: ids.broiler, day: "2025-12-29", changes: { dead: 0, culled: 0 } }))).toEqual(["applied"]);
    expect(await db.dailyEntry.findFirstOrThrow({ where: { batchId: ids.broiler, day: new Date("2025-12-05T00:00:00Z") } })).toMatchObject({ dead: 1000, deathExceptional: false });

    // Not flagged yet: VAT out and by weight only, the epidemic carried by the survivors: 182 950,00 × 13 860 ÷ 17 860.
    const before = await closePreview(owner, 2025, clock);
    expect(before.ok && before.value.batches.find((b) => b.id === ids.broiler)).toMatchObject({ engaged: 18_295_000n, excluded: 0n, exceptionalDead: 0, split: "weight", cost: 14_197_576n });

    const flagged = epidemic(true);
    expect(await statuses({ ...owner, role: "manager" }, flagged)).toEqual(["applied"]);
    expect(await db.dailyEntry.findFirstOrThrow({ where: { batchId: ids.broiler, day: new Date("2025-12-05T00:00:00Z") } })).toMatchObject({ dead: 1000, deathCause: "disease", deathExceptional: true });
    expect(await db.auditEvent.findFirstOrThrow({ where: { mutationId: flagged.id } })).toMatchObject({ entity: "DailyEntry", before: { deathExceptional: false }, after: { deathExceptional: true } });
  });

  it("§7.1 L: 182 950,00 engaged net of VAT, 12 500,00 of the epidemic left out, by weight 132 275,31; provision 14 465,31; FN13 keeps the VAT", async () => {
    const preview = await closePreview(owner, 2025, clock);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.value.batches.find((b) => b.id === ids.broiler)).toMatchObject({
      costs: { direct: 18_240_000n, depreciation: 0n, indirect: 55_000n }, // 60 000,00 + 120 000,00 + 2 400,00; 550,00 of the 660,00
      engaged: 18_295_000n,
      excluded: 1_250_000n, // 120 000,00 by 5 Dec × 1 000 ÷ 9 600
      exceptionalDead: 1000,
      split: "weight",
      onHand: 6600,
      cost: 13_227_531n,
      suggested: 11_781_000n,
      provision: 1_446_531n,
    });
    expect(preview.value.entries.find((e) => e.kind === "batch")).toMatchObject({ action: "post", lines: [{ account: "31322", debit: 13_227_531n }, { account: "71311", credit: 13_227_531n }] });

    // FN13, the management result, is not changed: VAT included, every death carried, 66 000,00 + 132 000,00 + 2 640,00 + 660,00.
    const results = await batchResults(owner, "2025-12-31" as FarmDay);
    expect(results.ok && results.value.find((r) => r.id === ids.broiler)?.costCentimes).toBe(20_130_000n);

    // T130: the provision posts once the owner confirms the last sale price as its source, with the reason
    const basis = { source: "lastSale", price: "", costs: "", reason: "Épidémie de décembre, prix du vif en baisse" };
    expect(await saveYearEndValues(owner, { year: 2025, values: {}, batches: { [ids.broiler]: basis } })).toEqual({ ok: true, value: 1 });
    expect(await runClose(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await linesOf(`close:batch:${entity}:2025`)).toEqual([["2025-12-31", "31322", 13_227_531n, 0n], ["2025-12-31", "71311", 0n, 13_227_531n]]);
    expect(await linesOf(`close:provision:${entity}:2025`)).toEqual([["2025-12-31", "61961", 1_446_531n, 0n], ["2025-12-31", "3913", 0n, 1_446_531n]]);
  });

  it("the open year's close run reposts on the same accounts when the flag changes", async () => {
    expect(await statuses(owner, epidemic(false))).toEqual(["applied"]);
    const preview = await closePreview(owner, 2025, clock);
    expect(preview.ok && preview.value.entries.find((e) => e.kind === "batch")?.action).toBe("repost");
    expect(await runClose(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await linesOf(`close:batch:${entity}:2025`)).toEqual([
      ["2025-12-31", "31322", 13_227_531n, 0n],
      ["2025-12-31", "71311", 0n, 13_227_531n],
      ["2025-12-31", "71311", 13_227_531n, 0n], // Annulation
      ["2025-12-31", "31322", 0n, 13_227_531n],
      ["2025-12-31", "31322", 14_197_576n, 0n], // version 2: no exceptional mortality any more
      ["2025-12-31", "71311", 0n, 14_197_576n],
    ]);
  });
});
