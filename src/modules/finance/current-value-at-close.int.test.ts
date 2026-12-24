import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { storeFile } from "@/modules/documents";
import { listLegalEntities } from "@/modules/farm-registry";
import { attachValueProof, changeAccountingChoices, closeFiscalYear, closePreview, runClose, saveYearEndCount, saveYearEndValues } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// SPEC-finance FC4, FQ20, §7.1 M (T130; the accountant's opinion of 2026-12-16): fixture C's broiler batch, the 2 000
// birds sold weighing 4 000 kg (by weight since T129): 145 846,89 at cost, 7 600 on hand, weighed at 2 100 g on 28 Dec,
// the farm's last sale 8,50 DH/kg on 10 Dec.
const clock = fixedClock("2026-06-15T10:00:00Z");
const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2025-11-05T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: { id: string; type: string; payload: unknown; createdAt: string }[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);

/** Every line posted for a source, its versions and their cancellations: [day, account, debit, credit]. */
async function linesOf(sourceId: string) {
  const ids = (await db.journalEntry.findMany({ where: { sourceModule: "finance", sourceId }, select: { id: true } })).map((e) => e.id);
  const lines = await db.journalLine.findMany({ where: { entry: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] } }, include: { entry: true }, orderBy: [{ entry: { id: "asc" } }, { debitCentimes: "desc" }, { account: "asc" }] });
  return lines.map((l) => [l.entry.day.toISOString().slice(0, 10), l.account, l.debitCentimes, l.creditCentimes]);
}

describe("a batch's current value at the close: price source, point-of-sale costs, justification (SPEC-finance FC4, FQ20, T130)", () => {
  let owner: TenantContext, entity: string;
  const ids = { farm: uuidv7(), b1: uuidv7(), supplier: uuidv7(), feed: uuidv7(), buyer: uuidv7(), broiler: uuidv7() };
  const batch = async () => {
    const preview = await closePreview(owner, 2025, clock);
    if (!preview.ok) throw new Error(preview.error);
    return { batch: preview.value.batches.find((b) => b.id === ids.broiler)!, entries: preview.value.entries };
  };
  const save = (basis: { source: string; price: string; costs: string; reason: string }) => saveYearEndValues(owner, { year: 2025, values: {}, batches: { [ids.broiler]: basis } });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.createMany({ data: [{ id: "ross-308", name: "Ross 308" }] });
    owner = await tenant("+212600000001", "Ferme A");
    entity = (await listLegalEntities(owner))[0].id;
    expect(await changeAccountingChoices(owner, entity, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(
      await statuses(
        owner,
        m("farm-registry.createFarm", { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("farm-registry.createHouse", { id: ids.b1, farmId: ids.farm, name: "B1", areaM2: 1000, capacity: 12000, type: "closed" }),
        m("inventory.createSupplier", { id: ids.supplier, name: "Alf", phone: null }),
        m("inventory.createStockItem", { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Croissance", unit: "kg", lot: null, expiresOn: null }),
        m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: ids.feed, day: "2025-10-25", quantity: 25_000_000, unitPriceCentimes: "480", paidCentimes: "0", dueOn: null }),
        m("sales.createBuyer", { id: ids.buyer, name: "Hamid", phone: null, type: "trader" }),
        m("flock.placeBatch", { id: ids.broiler, houseId: ids.b1, species: "broiler", strainId: "ross-308", placedOn: "2025-11-01", chicksPlaced: 10_000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "600", dayOldWeightGrams: null }),
        m("flock.recordDay", { batchId: ids.broiler, day: "2025-11-20", changes: { dead: 400, culled: 0, feed: { stockItemId: ids.feed, grams: 12_500_000 } } }),
        m("flock.recordDay", { batchId: ids.broiler, day: "2025-12-20", changes: { dead: 0, culled: 0, feed: { stockItemId: ids.feed, grams: 12_500_000 } } }),
        m("finance.recordExpense", { id: uuidv7(), day: "2025-12-15", category: "vet_fees", amountCentimes: "240000", paidFrom: "credit", treasuryId: null, note: null, batchId: ids.broiler, serviceMonth: null }),
        m("sales.recordSale", { id: uuidv7(), batchId: ids.broiler, buyerId: ids.buyer, day: "2025-12-10", birds: 2000, farmWeightGrams: 4_000_000, buyerWeightGrams: null, pricePerKgCentimes: "850", paymentMethod: "cash", paidCentimes: "3400000", instrument: null }),
        m("flock.recordWeighing", { id: uuidv7(), batchId: ids.broiler, day: "2025-12-28", sample: { totalGrams: 105_000, count: 50 } }),
      ),
    ).toEqual(Array(12).fill("applied"));
    expect(await saveYearEndCount(owner, { year: 2025, counts: { [ids.broiler]: "7 600" } })).toEqual({ ok: true, value: 1 });
  });

  it("§7.1 M 1: the suggestion is the last sale price, shown with the weighing it uses; the run refuses its provision until a source is confirmed", async () => {
    const { batch: b } = await batch();
    expect(b).toMatchObject({ cost: 14_584_689n, unit: "kg", weighing: { day: "2025-12-28", count: 50, totalGrams: 105_000 }, lastSale: { price: 850n, day: "2025-12-10" }, suggested: 13_566_000n, basis: null, confirmed: false, provision: 1_018_689n, toConfirm: true });
    expect(await runClose(owner, { year: 2025 }, clock)).toEqual({ ok: false, error: "BATCH_VALUE_UNCONFIRMED" });
    expect(await db.journalEntry.count({ where: { legalEntityId: entity, sourceId: { startsWith: "close:" } } })).toBe(0); // no close entry
    // workers never see the close nor these amounts
    expect(await closePreview({ ...owner, role: "worker" }, 2025, clock)).toEqual({ ok: false, error: "FORBIDDEN" });
  });

  it("§7.1 M 3 by weight: a published market price, 9,20 DH/kg, less 2 000,00 of point-of-sale costs: 144 832,00, provision 1 014,89 with its reason; the weighing kept with the figures", async () => {
    expect(await save({ source: "lastSale", price: "9", costs: "", reason: "x" })).toEqual({ ok: false, error: "LAST_SALE_PRICE_DIFFERS" });
    expect(await save({ source: "market", price: "", costs: "2000", reason: "" })).toEqual({ ok: false, error: "INVALID_INPUT" }); // a market price is typed
    expect(await save({ source: "market", price: "9,20", costs: "2 000", reason: "" })).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" });
    expect(await saveYearEndValues({ ...owner, role: "manager" }, { year: 2025, values: {}, batches: { [ids.broiler]: { source: "market", price: "9,20", costs: "2 000", reason: "Cours publié en baisse" } } })).toEqual({ ok: false, error: "FORBIDDEN" });
    expect(await save({ source: "market", price: "9,20", costs: "2 000", reason: "Cours publié en baisse" })).toEqual({ ok: true, value: 1 });

    const { batch: b, entries } = await batch();
    expect(b).toMatchObject({ basis: { source: "market", price: 920n, costs: 200_000n, reason: "Cours publié en baisse", weighing: { day: "2025-12-28", count: 50, totalGrams: 105_000 }, proofFileId: null }, confirmed: true, current: 14_483_200n, provision: 101_489n, toConfirm: false });
    expect(entries.find((e) => e.kind === "provision")).toMatchObject({ lines: [{ account: "61961", debit: 101_489n }, { account: "3913", credit: 101_489n }] });
    const audited = await db.auditEvent.findFirstOrThrow({ where: { entity: "YearEndValue", organizationId: owner.organizationId, action: "create" } });
    expect(audited.after).toMatchObject({ priceSource: "market", priceCentimes: "920", pointOfSaleCentimes: "200000", reason: "Cours publié en baisse", weighing: { day: "2025-12-28", count: 50, totalGrams: 105_000 } });
    expect(await save({ source: "market", price: "9,20", costs: "2 000", reason: "Cours publié en baisse" })).toEqual({ ok: true, value: 0 }); // the same: nothing written

    // The proof is of a source and a price: a new price drops it (the file stays, its id in the audit), the costs or
    // the reason alone keep it.
    const attach = async () => {
      const stored = await storeFile(owner, "receipt", png, (tx, fileId) => attachValueProof(owner, b.basis!.id, fileId, tx));
      if (!stored.ok) throw new Error(stored.error);
      return stored.value.id;
    };
    const proof = async () => (await batch()).batch.basis?.proofFileId;
    const first = await attach();
    expect(await save({ source: "market", price: "9,30", costs: "2 000", reason: "Cours publié en baisse" })).toEqual({ ok: true, value: 1 });
    expect(await proof()).toBeNull();
    const dropped = await db.auditEvent.findFirstOrThrow({ where: { entity: "YearEndValue", entityId: b.basis!.id, action: "update" }, orderBy: { id: "desc" } });
    expect([dropped.before, dropped.after]).toMatchObject([{ priceCentimes: "920", proofFileId: first }, { priceCentimes: "930", proofFileId: null }]);
    expect(await db.storedFile.count({ where: { id: first } })).toBe(1); // not deleted
    const second = await attach(); // a new proof attaches
    expect(await save({ source: "market", price: "9,30", costs: "2 100", reason: "Cours publié du 31 décembre" })).toEqual({ ok: true, value: 1 });
    expect(await proof()).toBe(second);
    expect(await save({ source: "market", price: "9,20", costs: "2 000", reason: "Cours publié en baisse" })).toEqual({ ok: true, value: 1 }); // back to M 3
    expect(await proof()).toBeNull();

    expect(await runClose(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await linesOf(`close:batch:${entity}:2025`)).toEqual([["2025-12-31", "31322", 14_584_689n, 0n], ["2025-12-31", "71311", 0n, 14_584_689n]]); // the accounts unchanged
    expect(await linesOf(`close:provision:${entity}:2025`)).toEqual([["2025-12-31", "61961", 101_489n, 0n], ["2025-12-31", "3913", 0n, 101_489n]]);
  });

  it("attaches the price's proof through the documents module, once, owner only", async () => {
    const { batch: b } = await batch();
    const valueId = b.basis!.id;
    expect(await storeFile({ ...owner, role: "manager" }, "receipt", png, (tx, fileId) => attachValueProof({ ...owner, role: "manager" }, valueId, fileId, tx))).toEqual({ ok: false, error: "FORBIDDEN" });
    const stored = await storeFile(owner, "receipt", png, (tx, fileId) => attachValueProof(owner, valueId, fileId, tx));
    if (!stored.ok) throw new Error(stored.error);
    expect((await batch()).batch.basis?.proofFileId).toBe(stored.value.id);
    expect(await storeFile(owner, "receipt", png, (tx, fileId) => attachValueProof(owner, valueId, fileId, tx))).toEqual({ ok: false, error: "FILE_ALREADY_ATTACHED" });
    expect(await storeFile(owner, "receipt", png, (tx, fileId) => attachValueProof(owner, uuidv7(), fileId, tx))).toEqual({ ok: false, error: "NOT_FOUND" });
  });

  it("frozen after the run, except a basis a later weighing undid: confirmed again, the open year's run reposts both entries on the same accounts", async () => {
    expect(await save({ source: "similar", price: "8", costs: "2 000", reason: "Référence du secteur" })).toEqual({ ok: false, error: "COUNT_FROZEN" });
    // A weighing of 30 Dec, 2 000 g: the market basis no longer holds, back to the suggestion, to confirm again.
    expect(await statuses(owner, m("flock.recordWeighing", { id: uuidv7(), batchId: ids.broiler, day: "2025-12-30", sample: { totalGrams: 100_000, count: 50 } }))).toEqual(["applied"]);
    const { batch: stale } = await batch();
    expect(stale).toMatchObject({ cost: 14_440_000n, confirmed: false, current: 12_920_000n, toConfirm: true }); // 18 240 000 × 15 200 kg ÷ 19 200 kg; 15 200 kg × 8,50
    expect(await runClose(owner, { year: 2025 }, clock)).toEqual({ ok: false, error: "BATCH_VALUE_UNCONFIRMED" });
    expect(await save({ source: "market", price: "9,20", costs: "2 000", reason: "Cours publié en baisse" })).toEqual({ ok: true, value: 1 });
    expect((await batch()).batch).toMatchObject({ confirmed: true, current: 13_784_000n, provision: 656_000n }); // 15 200 kg × 9,20 − 2 000,00
    expect((await batch()).batch.basis?.proofFileId).not.toBeNull(); // the proof stays with the basis

    expect(await runClose(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await linesOf(`close:provision:${entity}:2025`)).toEqual([
      ["2025-12-31", "61961", 101_489n, 0n],
      ["2025-12-31", "3913", 0n, 101_489n],
      ["2025-12-31", "3913", 101_489n, 0n], // Annulation
      ["2025-12-31", "61961", 0n, 101_489n],
      ["2025-12-31", "61961", 656_000n, 0n], // version 2
      ["2025-12-31", "3913", 0n, 656_000n],
    ]);
    expect((await linesOf(`close:batch:${entity}:2025`)).slice(-2)).toEqual([["2025-12-31", "31322", 14_440_000n, 0n], ["2025-12-31", "71311", 0n, 14_440_000n]]);
  });

  it("a closed year is not recomputed: its run is refused", async () => {
    expect(await closeFiscalYear(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await runClose(owner, { year: 2025 }, clock)).toEqual({ ok: false, error: "PERIOD_LOCKED" });
  });
});
