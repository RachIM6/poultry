import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, closeFiscalYear, postPending } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// T126: SPEC-finance FC7, FQ31 (the accountant's opinion of 2026-12-16): a home consumption the farm never sold and no
// one priced is « à valoriser »: it posts nothing, and its fiscal year can't close until its price is typed. Fiscal
// year 2026, closed in 2027.
const clock = fixedClock("2027-06-15T10:00:00Z");
const m = (type: string, payload: unknown) => ({ id: uuidv7(), type, payload, createdAt: "2026-06-10T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: ReturnType<typeof m>[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const linesOf = async (sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceId } }, include: { entry: true }, orderBy: { debitCentimes: "desc" } })).map((l) => [l.entry.journal, l.account, l.debitCentimes, l.creditCentimes]);

describe("the year close waits for the home consumptions « à valoriser » (SPEC-finance FC7, FCX6, FQ31)", () => {
  let owner: TenantContext, entity: string;
  const ids = { farm: uuidv7(), house: uuidv7(), batch: uuidv7(), taken: uuidv7() };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.create({ data: { id: "ross-308", name: "Ross 308" } });
    owner = await tenant("+212600000001", "Ferme A");
    entity = (await listLegalEntities(owner))[0].id;
    expect(await changeAccountingChoices(owner, entity, { books: "ledger", pcaOverlay: false, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true }); // FN2: CGNC only
    expect(
      await statuses(
        owner,
        m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("farm-registry.createHouse", { id: ids.house, farmId: ids.farm, name: "B1", areaM2: 1200, capacity: 12000, type: "closed" }),
        m("flock.placeBatch", { id: ids.batch, houseId: ids.house, strainId: "ross-308", placedOn: "2026-05-01", chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null }),
        // 2 hens by the head to an employee: never sold by the head, no price typed
        m("sales.recordConsumption", { id: ids.taken, batchId: ids.batch, day: "2026-06-10", takenBy: "employee", kind: "perHead", lines: [{ item: "hen", birds: 2 }], farmWeightGrams: null }),
      ),
    ).toEqual(Array(4).fill("applied"));
    await postPending(owner);
  }, 60_000);

  it("refuses to close the year while a home consumption of it is « à valoriser », and posts nothing for it", async () => {
    expect(await linesOf(ids.taken)).toEqual([]);
    expect(await closeFiscalYear(owner, { year: 2026 }, clock)).toEqual({ ok: false, error: "CONSUMPTION_TO_VALUE" });
    expect(await db.fiscalYearClose.count({ where: { legalEntityId: entity } })).toBe(0);
  });

  it("once its price is typed, posts it as any home consumption (D 61713 / C 7183 with the PCA off) and no longer holds the close", async () => {
    const correct = m("sales.correctSale", { saleId: ids.taken, pricePerKgCentimes: null, linePrices: ["4500"], vatCentimes: "0" });
    expect(await statuses({ ...owner, role: "manager" }, correct)).toEqual(["applied"]);
    await postPending(owner);
    expect(await linesOf(ids.taken)).toEqual([["OD", "61713", 9_000n, 0n], ["OD", "7183", 0n, 9_000n]]); // 2 × 45,00
    expect(await closeFiscalYear(owner, { year: 2026 }, clock)).not.toEqual({ ok: false, error: "CONSUMPTION_TO_VALUE" });
  });
});
