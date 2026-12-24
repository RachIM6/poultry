import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { createOrganization } from "@/modules/farm-registry";
import { postPending, saveBudget, thresholdTracker } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2026-03-10T08:00:00+01:00" });

// SPEC-finance FN17, §9 FQ5 and FQ32 (the accountant's opinion of 2026-12-16): the year's status from realised sales with
// the three-year rule, and only the sales planned before the fiscal year's last day.
describe("5 M DH tracker over a fiscal year: status and planned sales up to the close (FN17, FQ5, FQ32)", () => {
  let a: TenantContext;
  const ids = { farm: uuidv7(), h1: uuidv7(), h2: uuidv7(), h3: uuidv7(), past: uuidv7(), base: uuidv7(), open: uuidv7(), buyer: uuidv7() };
  const sale = (batchId: string, day: string, birds: number, grams: number) =>
    m("sales.recordSale", { id: uuidv7(), batchId, buyerId: ids.buyer, day, birds, farmWeightGrams: grams, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "credit", paidCentimes: "0", instrument: null });
  const place = (id: string, houseId: string, placedOn: string, chicksPlaced: number) =>
    m("flock.placeBatch", { id, houseId, strainId: "ross-308", placedOn, chicksPlaced, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null });
  // planned sales: plannedGrams × 15,00 DH/kg
  const budget = (name: string, plannedGrams: string, more: { batchId?: string; basedOn?: string; saleDay?: string; placeOn?: string }) =>
    ({ id: uuidv7(), name, basedOn: null, batchId: null, chicks: "1000", chickPriceCentimes: "550", feedGrams: "0", feedPricePerKgCentimes: "460", otherCostCentimes: "0", plannedGrams, salePricePerKgCentimes: "1500", ...more });
  const saved = async (input: unknown, createdAt: string) => {
    const r = await saveBudget(a, input);
    if (!r.ok) throw new Error(r.error);
    await db.budget.update({ where: { id: r.value }, data: { createdAt: new Date(createdAt) } });
  };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.create({ data: { id: "ross-308", name: "Ross 308" } });
    a = await tenant("+212600000001", "Ferme A");
    const house = (id: string, name: string) => m("farm-registry.createHouse", { id, farmId: ids.farm, name, areaM2: 1000, capacity: 10000, type: "closed" });
    const pushed = await push(
      a,
      [
        m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        house(ids.h1, "B1"),
        house(ids.h2, "B2"),
        house(ids.h3, "B3"),
        m("sales.createBuyer", { id: ids.buyer, name: "Hamid", phone: null, type: "trader" }),
        place(ids.past, ids.h3, "2025-01-01", 10000),
        sale(ids.past, "2025-06-01", 1000, 340_000_000), // 5 100 000,00 in 2025: over the threshold
        // the base batch: 1 kg in 4 sold on day 35, the rest on day 45, when it closes
        place(ids.base, ids.h2, "2026-01-15", 1000),
        sale(ids.base, "2026-02-19", 500, 1_000_000), // 15 000,00
        sale(ids.base, "2026-03-01", 500, 3_000_000), // 45 000,00
        place(ids.open, ids.h1, "2026-11-20", 10000),
        sale(ids.open, "2026-11-25", 100, 200_000), // 3 000,00 sold so far by the open batch
      ],
      registry,
    );
    expect(pushed.results.filter((r) => r.status !== "applied")).toEqual([]);
    await postPending(a);
    expect((await db.batch.findUniqueOrThrow({ where: { id: ids.base } })).status).toBe("closed");

    // 600 000,00 for the open batch, spread as its base sold (days 35 and 45 from 20 Nov 2026): 1/4 before 31 Dec
    await saved(budget("Bande B1", "40000000", { batchId: ids.open, basedOn: ids.base }), "2026-11-20T08:00:00Z");
    await saved(budget("Placée en octobre", "2000000", { placeOn: "2026-10-01", saleDay: "42" }), "2026-09-01T08:00:00Z"); // 30 000,00 sold 12 Nov 2026
    await saved(budget("Placée en décembre", "4000000", { placeOn: "2026-12-01", saleDay: "42" }), "2026-11-01T08:00:00Z"); // sold 12 Jan 2027: 0
    await saved(budget("Placée l'an dernier", "4000000", { placeOn: "2025-10-01", saleDay: "42" }), "2026-02-01T08:00:00Z"); // sold Nov 2025: 0
    await saved(budget("Sans date", "1000000", {}), "2026-06-01T08:00:00Z"); // 15 000,00: no placement day, counted in full
  });

  it("counts the linked budget up to the close less what its batch sold, dated budgets within the year, undated ones in full", async () => {
    const t = await thresholdTracker(a, fixedClock("2026-12-10T10:00:00Z"));
    if (!t.ok || !t.value) throw new Error("no tracker");
    expect(t.value).toMatchObject({
      fiscalYear: { from: "2026-01-01", to: "2026-12-31" },
      bookedCentimes: 6_300_000n, // 15 000 + 45 000 + 3 000
      // 150 000 − 3 000 (open batch) + 30 000 (October) + 0 (December, last year) + 15 000 (undated)
      plannedCentimes: 19_200_000n,
      plannedInFull: true,
    });
  });

  it("gives the year's status from realised sales: 2025 over, so 2026 stays taxable until 2029 (three-year rule)", async () => {
    const t = await thresholdTracker(a, fixedClock("2026-12-10T10:00:00Z"));
    if (!t.ok || !t.value) throw new Error("no tracker");
    expect(t.value.status).toEqual({ over: false, exempt: false, waitYears: 3, exemptFrom: "2029-01-01", assumed: false });
    expect(t.value.history.map((h) => [h.from, h.bookedCentimes, h.over, h.complete])).toEqual([
      ["2025-01-01", 510_000_000n, true, false], // the books start on 1 June 2025
      ["2024-01-01", 0n, false, false],
      ["2023-01-01", 0n, false, false],
    ]);
  });

  it("has no planned sales left in full once every budget is dated, and none for a closed year", async () => {
    const t = await thresholdTracker(a, fixedClock("2027-02-10T10:00:00Z")); // fiscal year 2027
    if (!t.ok || !t.value) throw new Error("no tracker");
    // the open batch: 600 000 planned in all, less 3 000 sold; December's 60 000 (12 Jan 2027); undated: saved in 2026
    expect(t.value).toMatchObject({ bookedCentimes: 0n, plannedCentimes: 65_700_000n, plannedInFull: false });
    expect(t.value.status).toMatchObject({ exempt: false, waitYears: 2, exemptFrom: "2029-01-01" });
  });

  it("leaves a cooperative out of the 5 M DH threshold (CGI art. 7-I)", async () => {
    const user = await db.user.create({ data: { phoneNumber: "+212600000003", name: "C", email: "212600000003@phone.invalid" } });
    const coop = await createOrganization(user.id, { name: "Coopérative", form: "cooperative", locale: "fr" });
    if (!coop.ok) throw new Error(coop.error);
    expect(await thresholdTracker(coop.value, fixedClock("2026-12-10T10:00:00Z"))).toEqual({ ok: false, error: "COOPERATIVE" });
  });
});
