import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, closeFiscalYear, postPending, runClose, saveHensSchedules, setPeriodLocked } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// SPEC-finance FC6 classic, T125 (FQ8, the accountant's opinion of 2026-12-16): a laying flock's cull posts its exit
// entry on the cull day, with the depreciation up to it; the close run posts only the rest of the year.
const clock = fixedClock("2027-06-15T10:00:00Z");
const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2026-11-05T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: { id: string; type: string; payload: unknown; createdAt: string }[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const house = (id: string, farmId: string, name: string) => m("farm-registry.createHouse", { id, farmId, name, areaM2: 1000, capacity: 12000, type: "closed" });
// point-of-lay hens at 60,00, 18 weeks old
const hens = (id: string, houseId: string, placedOn: string, birds: number) =>
  m("flock.placeBatch", { id, houseId, species: "layer", strainId: "isa-brown", placedOn, chicksPlaced: birds, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "6000", dayOldWeightGrams: null, ageAtPlacementDays: 126 });
const sale = (id: string, batchId: string, buyerId: string, day: string, birds: number) =>
  m("sales.recordSale", { id, batchId, buyerId, day, birds, farmWeightGrams: birds * 2000, buyerWeightGrams: null, pricePerKgCentimes: "1000", paymentMethod: "credit", paidCentimes: "0", instrument: null });

/** A source's latest version: its day and lines sorted [account, debit, credit], and whether an entry reverses it. */
async function latest(sourceId: string) {
  const e = await db.journalEntry.findFirst({ where: { sourceModule: "finance", sourceId }, orderBy: { sourceVersion: "desc" }, include: { lines: true } });
  if (!e) return null;
  return {
    day: e.day.toISOString().slice(0, 10),
    reversed: (await db.journalEntry.count({ where: { reversesId: e.id } })) > 0,
    lines: e.lines.map((l) => [l.account, l.debitCentimes, l.creditCentimes]).sort((a, b) => String(a).localeCompare(String(b))),
  };
}

/** Σ debit − credit on an account over a fiscal year, every entry included (reversals too). */
async function yearNet(ctx: TenantContext, account: string, year: number) {
  const r = await db.journalLine.aggregate({
    where: { organizationId: ctx.organizationId, account, entry: { day: { gte: new Date(`${year}-01-01T00:00:00Z`), lte: new Date(`${year}-12-31T00:00:00Z`) } } },
    _sum: { debitCentimes: true, creditCentimes: true },
  });
  return (r._sum.debitCentimes ?? 0n) - (r._sum.creditCentimes ?? 0n);
}

describe("laying hens culled on their day (SPEC-finance FC6, T125)", () => {
  let owner: TenantContext;
  let entity: string;
  const ids = { farm: uuidv7(), l1: uuidv7(), l2: uuidv7(), a: uuidv7(), b: uuidv7(), buyer: uuidv7(), bSale: uuidv7(), aJune: uuidv7() };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.create({ data: { id: "isa-brown", name: "ISA Brown", productionTypes: ["pullet", "layer"] } });
    owner = await tenant("+212600000021", "Ferme Réforme");
    entity = (await listLegalEntities(owner))[0].id;
    expect(await changeAccountingChoices(owner, entity, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true }); // classic (FQ7a)
    expect(
      await statuses(
        owner,
        m("farm-registry.createFarm", { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        house(ids.l1, ids.farm, "L1"),
        house(ids.l2, ids.farm, "L2"),
        m("sales.createBuyer", { id: ids.buyer, name: "Hamid", phone: null, type: "trader" }),
      ),
    ).toEqual(Array(4).fill("applied"));
  });

  it("a cull of a year closed before T125 stays in its close entry, until the close run posts the year again: then once, on its day", async () => {
    // Flock B: 500 hens at 60,00 (30 000,00 on 23711) placed on 6 January 2025; 100 sold on 10 July 2025.
    expect(await statuses(owner, hens(ids.b, ids.l2, "2025-01-06", 500), sale(ids.bSale, ids.b, ids.buyer, "2025-07-10", 100))).toEqual(["applied", "applied"]);
    await postPending(owner);
    // The close run before T125 posted the year's charge and the cull's removal together (life 12, cull value 6 000,00:
    // January–June 24 000 × 6 ÷ 12 = 12 000,00; a fifth leaves, gross 6 000, accumulated 2 400; July–December on the rest
    // 9 600,00; year 21 600,00).
    await db.journalEntry.create({
      data: {
        id: uuidv7(),
        organizationId: owner.organizationId,
        legalEntityId: entity,
        journal: "OD",
        day: new Date("2025-12-31T00:00:00Z"),
        label: "Poules pondeuses et poulettes",
        sourceModule: "finance",
        sourceId: `close:hens:${entity}:2025`,
        sourceVersion: 1,
        createdBy: owner.userId,
        lines: {
          create: [
            ["61937", 2_160_000n, 0n],
            ["28371", 0n, 2_160_000n],
            ["28371", 240_000n, 0n],
            ["6187", 360_000n, 0n],
            ["23711", 0n, 600_000n],
          ].map(([account, debitCentimes, creditCentimes]) => ({ organizationId: owner.organizationId, account: account as string, debitCentimes: debitCentimes as bigint, creditCentimes: creditCentimes as bigint })),
        },
      },
    });
    expect(await saveHensSchedules(owner, { year: 2025, values: { [ids.b]: { life: "12", cull: "6 000" } } })).toEqual({ ok: true, value: 1 });
    expect(await latest(`cull:${ids.b}:2025-07-10`)).toBeNull(); // its close entry carries it: no double
    expect(await closeFiscalYear(owner, { year: 2025 }, clock)).toEqual({ ok: false, error: "CLOSE_RUN_PENDING" }); // the run posts it again first

    expect(await runClose(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await latest(`close:hens:${entity}:2025`)).toMatchObject({ reversed: false, lines: [["28371", 0n, 960_000n], ["61937", 960_000n, 0n]] });
    expect(await latest(`cull:${ids.b}:2025-07-10`)).toEqual({
      day: "2025-07-10",
      reversed: false,
      lines: [["23711", 0n, 600_000n], ["28371", 0n, 1_200_000n], ["28371", 240_000n, 0n], ["6187", 360_000n, 0n], ["61937", 1_200_000n, 0n]],
    });
    expect(await yearNet(owner, "61937", 2025)).toBe(2_160_000n); // the year's charge, as before
    expect(await yearNet(owner, "6187", 2025)).toBe(360_000n);
    expect(await yearNet(owner, "23711", 2025)).toBe(2_400_000n); // 30 000,00 in, 6 000,00 out
    await postPending(owner);
    expect(await db.journalEntry.count({ where: { sourceModule: "finance", sourceId: `cull:${ids.b}:2025-07-10` } })).toBe(1);

    // The year closed (FCX6): a cull of it is never posted again, even when its sale is cancelled afterwards.
    expect(await closeFiscalYear(owner, { year: 2025 }, clock)).toMatchObject({ ok: true });
    expect(await statuses(owner, m("sales.cancelSale", { saleId: ids.bSale }))).toEqual(["applied"]);
    await postPending(owner);
    expect(await latest(`cull:${ids.b}:2025-07-10`)).toMatchObject({ day: "2025-07-10", reversed: false });
  });

  it("posts each cull on its day with the charge since the last one, in the first open month when locked; reverses one cancelled; the close posts the rest", async () => {
    // Flock A: 1 000 hens at 60,00 (60 000,00) placed on 5 January 2026; life 12 months, cull value 12 000,00: base 48 000,00.
    expect(await statuses(owner, hens(ids.a, ids.l1, "2026-01-05", 1000))).toEqual(["applied"]);
    await postPending(owner);
    expect(await saveHensSchedules(owner, { year: 2026, values: { [ids.a]: { life: "12", cull: "12 000" } } })).toEqual({ ok: true, value: 1 });

    // 200 sold on 20 April, a locked month: January–March 48 000 × 3 ÷ 12 = 12 000,00; a fifth leaves (gross 12 000,00,
    // accumulated 2 400,00, net 9 600,00), posted on 1 May (FN5).
    expect(await setPeriodLocked(owner, entity, "2026-04", true)).toMatchObject({ ok: true });
    expect(await statuses(owner, sale(uuidv7(), ids.a, ids.buyer, "2026-04-20", 200))).toEqual(["applied"]);
    await postPending(owner);
    expect(await latest(`cull:${ids.a}:2026-04-20`)).toEqual({
      day: "2026-05-01",
      reversed: false,
      lines: [["23711", 0n, 1_200_000n], ["28371", 0n, 1_200_000n], ["28371", 240_000n, 0n], ["6187", 960_000n, 0n], ["61937", 1_200_000n, 0n]],
    });

    // 100 sold on 15 June, then cancelled: posted (April–May on the rest, 28 800 × 2 ÷ 9 = 6 400,00), then reversed.
    expect(await statuses(owner, sale(ids.aJune, ids.a, ids.buyer, "2026-06-15", 100))).toEqual(["applied"]);
    await postPending(owner);
    expect(await latest(`cull:${ids.a}:2026-06-15`)).toMatchObject({ day: "2026-06-15", reversed: false, lines: expect.arrayContaining([["61937", 640_000n, 0n], ["23711", 0n, 600_000n]]) });
    expect(await statuses(owner, m("sales.cancelSale", { saleId: ids.aJune }))).toEqual(["applied"]);
    await postPending(owner);
    expect(await latest(`cull:${ids.a}:2026-06-15`)).toMatchObject({ reversed: true });

    // The 800 left sold on 10 August, the flock closes: April–July on the rest, 28 800 × 4 ÷ 9 = 12 800,00; everything
    // left leaves (gross 48 000,00, accumulated 9 600 + 12 800 = 22 400,00, net 25 600,00 to 6187).
    expect(await statuses(owner, sale(uuidv7(), ids.a, ids.buyer, "2026-08-10", 800))).toEqual(["applied"]);
    await postPending(owner);
    expect(await latest(`cull:${ids.a}:2026-08-10`)).toEqual({
      day: "2026-08-10",
      reversed: false,
      lines: [["23711", 0n, 4_800_000n], ["28371", 0n, 1_280_000n], ["28371", 2_240_000n, 0n], ["6187", 2_560_000n, 0n], ["61937", 1_280_000n, 0n]],
    });

    // The close run: the flock's whole charge went with its culls, nothing left to post for it; the year's 61937 is the
    // year's charge, 12 000,00 + 12 800,00 (flock B's life ended in 2025: none in 2026).
    expect(await runClose(owner, { year: 2026 }, clock)).toMatchObject({ ok: true });
    expect(await latest(`close:hens:${entity}:2026`)).toBeNull();
    expect(await yearNet(owner, "61937", 2026)).toBe(2_480_000n);
    expect(await yearNet(owner, "23711", 2026)).toBe(2_400_000n); // flock B's 24 000,00 brought forward; flock A's 60 000,00 in, all of it out
    expect(await db.journalEntry.count({ where: { sourceModule: "finance", sourceId: { startsWith: `cull:${ids.a}:` }, reversesId: null } })).toBe(3);
  });
});
