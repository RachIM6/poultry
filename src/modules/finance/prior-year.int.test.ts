import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import type { PushedMutation } from "@/lib/sync/protocol";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, postPending, setPeriodLocked } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { twoTenants } from "@/test/tenant";

// SPEC-finance FN5 (T127): a record synced after its fiscal year's close (FCX6) is posted on the 1st of the first open
// month, on its poste's "exercices antérieurs" account; one moved inside a year still open keeps its accounts.
const m = (type: string, payload: unknown): PushedMutation => ({ id: uuidv7(), type, payload, createdAt: "2026-03-02T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: PushedMutation[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const idOf = (x: PushedMutation) => (x.payload as { id: string }).id;
const OK = { ok: true, value: undefined };

/** Every entry posted for a record, its reversals included, in posting order: [day, label, [account, debit, credit]…]. */
async function entriesOf(sourceId: string) {
  const ids = (await db.journalEntry.findMany({ where: { sourceId }, select: { id: true } })).map((e) => e.id);
  const entries = await db.journalEntry.findMany({
    where: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] },
    include: { lines: { orderBy: [{ debitCentimes: "desc" }, { account: "asc" }] } },
    orderBy: { id: "asc" },
  });
  return entries.map((e) => [e.day.toISOString().slice(0, 10), e.label, e.lines.map((l) => [l.account, l.debitCentimes, l.creditCentimes])]);
}

/** FCX6 as closeFiscalYear leaves it: every month of 2025 locked and the year marked closed. */
async function close2025(ctx: TenantContext, entity: string) {
  for (let month = 1; month <= 12; month++) expect(await setPeriodLocked(ctx, entity, `2025-${String(month).padStart(2, "0")}`, true)).toEqual(OK);
  await db.fiscalYearClose.create({ data: { organizationId: ctx.organizationId, legalEntityId: entity, day: new Date("2025-12-31T00:00:00Z"), closedBy: ctx.userId, closedAt: new Date("2026-02-15T10:00:00Z") } });
}

/** A farm with a broiler batch placed on 1 November 2025 (no price: nothing posted), a supplier, its feed and a buyer. */
async function farmOf(ctx: TenantContext) {
  const ids = { farm: uuidv7(), house: uuidv7(), batch: uuidv7(), supplier: uuidv7(), feed: uuidv7(), buyer: uuidv7() };
  expect(
    await statuses(
      ctx,
      m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
      m("farm-registry.createHouse", { id: ids.house, farmId: ids.farm, name: "B1", areaM2: 1000, capacity: 10_000, type: "closed" }),
      m("flock.placeBatch", { id: ids.batch, houseId: ids.house, strainId: "ross-308", placedOn: "2025-11-01", chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null }),
      m("inventory.createSupplier", { id: ids.supplier, name: "Alf", phone: null }),
      m("inventory.createStockItem", { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Démarrage", unit: "kg", lot: null, expiresOn: null }),
      m("sales.createBuyer", { id: ids.buyer, name: "Abattoir Atlas", phone: null, type: "abattoir" }),
    ),
  ).toEqual(Array(6).fill("applied"));
  return {
    // 100 birds, 200 kg at 14,50: 2 900,00 DH on credit
    sale: (day: string) => m("sales.recordSale", { id: uuidv7(), batchId: ids.batch, buyerId: ids.buyer, day, birds: 100, farmWeightGrams: 200_000, buyerWeightGrams: null, pricePerKgCentimes: "1450", paymentMethod: "credit", paidCentimes: "0", instrument: null }),
    // 1 000 kg of feed at 4,50: 4 500,00 DH on credit
    purchase: (day: string) =>
      m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: ids.feed, day, quantity: 1_000_000, unitPriceCentimes: "450", paidCentimes: "0", vatCentimes: "0", paidMethod: "cash", dueOn: null }),
  };
}

describe("late records of a closed fiscal year on the prior-year accounts (SPEC-finance FN5, FCX6, T127)", () => {
  let a: TenantContext, b: TenantContext, farm: Awaited<ReturnType<typeof farmOf>>;

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.createMany({ data: [{ id: "ross-308", name: "Ross 308" }] });
    [a, b] = await twoTenants();
    const entity = (await listLegalEntities(a))[0].id;
    expect(await changeAccountingChoices(a, entity, { books: "ledger", pcaOverlay: true, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    farm = await farmOf(a);
    await close2025(a, entity);
  }, 60_000);

  it("posts a sale of the closed year on 7128 and a purchase on 6128, on the 1st of the next year, the balance-sheet lines unchanged", async () => {
    const sale = farm.sale("2025-12-20");
    const purchase = farm.purchase("2025-12-15");
    expect(await statuses(a, sale, purchase)).toEqual(["applied", "applied"]);
    await postPending(a);
    expect(await entriesOf(idOf(sale))).toEqual([["2026-01-01", "Vente", [["3421", 290_000n, 0n], ["7128", 0n, 290_000n]]]]);
    expect(await entriesOf(idOf(purchase))).toEqual([["2026-01-01", "Achat", [["6128", 450_000n, 0n], ["4411", 0n, 450_000n]]]]);
  });

  it("reverses and reposts a corrected late sale on the same prior-year account, and cancels it there (FN7)", async () => {
    const sale = farm.sale("2025-12-22");
    expect(await statuses(a, sale)).toEqual(["applied"]);
    await postPending(a);
    expect(await statuses(a, m("sales.correctSale", { saleId: idOf(sale), pricePerKgCentimes: "1500", linePrices: [], vatCentimes: "0" }))).toEqual(["applied"]);
    await postPending(a);
    expect(await statuses(a, m("sales.cancelSale", { saleId: idOf(sale) }))).toEqual(["applied"]);
    await postPending(a);
    expect(await entriesOf(idOf(sale))).toEqual([
      ["2026-01-01", "Vente", [["3421", 290_000n, 0n], ["7128", 0n, 290_000n]]],
      ["2026-01-01", "Annulation", [["7128", 290_000n, 0n], ["3421", 0n, 290_000n]]],
      ["2026-01-01", "Vente", [["3421", 300_000n, 0n], ["7128", 0n, 300_000n]]], // 200 kg × 15,00
      ["2026-01-01", "Annulation", [["7128", 300_000n, 0n], ["3421", 0n, 300_000n]]],
    ]);
  });

  it("keeps the accounts of a record moved inside a fiscal year still open", async () => {
    const entity = (await listLegalEntities(a))[0].id;
    expect(await setPeriodLocked(a, entity, "2026-02", true)).toEqual(OK);
    const sale = farm.sale("2026-02-10");
    const purchase = farm.purchase("2026-02-11");
    expect(await statuses(a, sale, purchase)).toEqual(["applied", "applied"]);
    await postPending(a);
    expect(await entriesOf(idOf(sale))).toEqual([["2026-03-01", "Vente", [["3421", 290_000n, 0n], ["712121", 0n, 290_000n]]]]);
    expect(await entriesOf(idOf(purchase))).toEqual([["2026-03-01", "Achat", [["612122", 450_000n, 0n], ["4411", 0n, 450_000n]]]]);
  });

  it("leaves a cash_book entity's lines as they are: it has no year close", async () => {
    const entity = (await listLegalEntities(b))[0].id;
    expect(await changeAccountingChoices(b, entity, { books: "cash_book", pcaOverlay: true, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    const own = await farmOf(b);
    await close2025(b, entity); // a year marked closed anyway (an entity that kept a ledger before): its books still don't move
    const sale = own.sale("2025-12-20");
    expect(await statuses(b, sale)).toEqual(["applied"]);
    await postPending(b);
    expect(await entriesOf(idOf(sale))).toEqual([["2026-01-01", "Vente", [["3421", 290_000n, 0n], ["712121", 0n, 290_000n]]]]);
  });
});
