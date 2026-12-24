import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { addFarmDays, farmDayOf } from "@/lib/kernel/farm-day";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { batchResults, changeAccountingChoices, postPending, readBooks } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

const m = (type: string, payload: unknown) => ({ id: uuidv7(), type, payload, createdAt: "2026-11-22T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: ReturnType<typeof m>[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const linesOf = async (sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceId } }, include: { entry: true }, orderBy: { debitCentimes: "desc" } })).map((l) => [l.entry.journal, l.account, l.debitCentimes, l.creditCentimes]);

describe("home consumption in the books (SPEC-finance FC7, FQ11, FQ21, FQ25, FQ31)", () => {
  let owner: TenantContext, other: TenantContext;
  const ids = { farm: uuidv7(), house: uuidv7(), batch: uuidv7(), buyer: uuidv7(), sale: uuidv7(), otherFarm: uuidv7(), otherHouse: uuidv7(), otherBatch: uuidv7() };
  const taken = { associate: uuidv7(), employee: uuidv7(), exploitant: uuidv7(), unvalued: uuidv7(), cgnc: uuidv7() };
  const today = farmDayOf(new Date());
  const consume = (id: string, batchId: string, takenBy: string, over: object = {}) =>
    m("sales.recordConsumption", { id, batchId, day: today, takenBy, kind: "live", birds: 10, farmWeightGrams: 20_000, ...over });
  const place = (id: string, houseId: string) =>
    m("flock.placeBatch", { id, houseId, strainId: "ross-308", placedOn: addFarmDays(today, -40), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.create({ data: { id: "ross-308", name: "Ross 308" } });
    owner = await tenant("+212600000001", "Ferme A"); // an individual exploitant (onboarding's form)
    other = await tenant("+212600000002", "Ferme B");
    expect(await changeAccountingChoices(owner, (await listLegalEntities(owner))[0].id, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(await changeAccountingChoices(other, (await listLegalEntities(other))[0].id, { books: "ledger", pcaOverlay: false, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true }); // FN2: CGNC only
    expect(
      await statuses(
        owner,
        m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("farm-registry.createHouse", { id: ids.house, farmId: ids.farm, name: "B1", areaM2: 1200, capacity: 12000, type: "closed" }),
        place(ids.batch, ids.house),
        m("sales.createBuyer", { id: ids.buyer, name: "Abattoir Atlas", phone: null, type: "abattoir" }),
        // 1 000 kg at 15,00 DH/kg = 15 000,00, paid
        m("sales.recordSale", { id: ids.sale, batchId: ids.batch, buyerId: ids.buyer, day: addFarmDays(today, -1), birds: 500, farmWeightGrams: 1_000_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "cash", paidCentimes: "1500000", instrument: null }),
        consume(taken.associate, ids.batch, "associate"), // 20 kg × 15,00 = 300,00
        consume(taken.employee, ids.batch, "employee", { pricePerKgCentimes: "1400" }), // typed: 20 kg × 14,00 = 280,00
        consume(taken.exploitant, ids.batch, "exploitant"), // 300,00
        consume(taken.unvalued, ids.batch, "associate", { kind: "perHead", lines: [{ item: "hen", birds: 2 }], farmWeightGrams: null }), // never sold by the head: 0
      ),
    ).toEqual(Array(9).fill("applied"));
    expect(
      await statuses(
        other,
        m("farm-registry.createFarm", { id: ids.otherFarm, name: "G", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("farm-registry.createHouse", { id: ids.otherHouse, farmId: ids.otherFarm, name: "B1", areaM2: 1200, capacity: 12000, type: "closed" }),
        place(ids.otherBatch, ids.otherHouse),
        consume(taken.cgnc, ids.otherBatch, "associate", { pricePerKgCentimes: "1500" }),
      ),
    ).toEqual(Array(4).fill("applied"));
    await postPending(owner);
    await postPending(other);
  });

  it("posts an associate's D 4463 / C 7140, an employee's D 61713 / C 7140 and the individual exploitant's D 1117 / C 7140 (FQ11) in OD; a sale as before", async () => {
    expect(await linesOf(taken.associate)).toEqual([["OD", "4463", 30_000n, 0n], ["OD", "7140", 0n, 30_000n]]);
    expect(await linesOf(taken.employee)).toEqual([["OD", "61713", 28_000n, 0n], ["OD", "7140", 0n, 28_000n]]);
    expect(await linesOf(taken.exploitant)).toEqual([["OD", "1117", 30_000n, 0n], ["OD", "7140", 0n, 30_000n]]);
    expect((await linesOf(ids.sale)).sort()).toEqual([["VT", "3421", 0n, 1_500_000n], ["VT", "3421", 1_500_000n, 0n], ["VT", "5161", 1_500_000n, 0n], ["VT", "712121", 0n, 1_500_000n]].sort());
  });

  // T126: FQ21, FQ25 (the accountant's opinion of 2026-12-16): 7140 lands on 7183 Production autoconsommée.
  it("posts it on 7183 with the PCA off: an associate's D 4463 / C 7183", async () => {
    expect(await linesOf(taken.cgnc)).toEqual([["OD", "4463", 30_000n, 0n], ["OD", "7183", 0n, 30_000n]]);
    const cgnc = await readBooks(other, today.slice(0, 7));
    expect(cgnc.ok && cgnc.value.unposted).toEqual([]);
  });

  // T126: FQ31: a product never sold and no price typed is « à valoriser », never 0 in the books.
  it("leaves a product never sold « à valoriser »: posts nothing, listed on /books, until a manager types its price", async () => {
    expect(await linesOf(taken.unvalued)).toEqual([]);
    const month = today.slice(0, 7);
    const books = await readBooks(owner, month);
    expect(books.ok && books.value.unposted.map((u) => [u.id, u.takenBy, u.birds, u.amountCentimes])).toEqual([[taken.unvalued, "associate", 2, 0n]]);
    expect(await postPending(owner)).toBe(0); // and it stays out

    // The owner or the manager types the market price (sales.correctSale, offline like the record): 2 hens × 40,00.
    const correct = m("sales.correctSale", { saleId: taken.unvalued, pricePerKgCentimes: null, linePrices: ["4000"], vatCentimes: "0" });
    expect(await statuses({ ...owner, role: "worker" }, correct)).not.toEqual(["applied"]); // workers never price (I5)
    expect(await statuses({ ...owner, role: "manager" }, { ...correct, id: uuidv7() })).toEqual(["applied"]);
    await postPending(owner);
    expect(await linesOf(taken.unvalued)).toEqual([["OD", "4463", 8_000n, 0n], ["OD", "7140", 0n, 8_000n]]);
    const after = await readBooks(owner, month);
    expect(after.ok && after.value.unposted).toEqual([]);
  });

  it("counts with the batch's sales and kg sold (FN13)", async () => {
    const rows = await batchResults(owner);
    const row = rows.ok ? rows.value.find((r) => r.id === ids.batch) : undefined;
    // 15 000,00 sold + 300,00 + 280,00 + 300,00 + 80,00 taken home (the last priced above); 1 000 kg + 3 × 20 kg
    expect(row).toMatchObject({ salesCentimes: 1_596_000n, soldGrams: 1_060_000 });
  });
});
