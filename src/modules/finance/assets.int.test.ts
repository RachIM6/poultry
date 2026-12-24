import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import {
  assetRegister,
  attachFixedAssetReceipt,
  cashForecast,
  changeAccountingChoices,
  createFixedAsset,
  disposeFixedAsset,
  exportBooks,
  payFixedAsset,
  postPending,
  readBooks,
  setPeriodLocked,
  treasuryOverview,
  updateFixedAsset,
} from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant, twoTenants } from "@/test/tenant";
import { unzip } from "@/test/unzip";

const clock = fixedClock("2028-06-15T10:00:00Z");
// SPEC-finance §7.1 A: the generator, 47 350,00, in service on 18 Sep 2026, 84 months typed by the owner.
const generator = (more: object = {}) => ({
  id: uuidv7(),
  label: "Groupe électrogène",
  category: "equipment",
  acquiredOn: "2026-09-18",
  inServiceOn: "2026-09-18",
  amountCentimes: "4735000",
  lifeMonths: 84,
  paidWith: "cash",
  ...more,
});
const linesOf = async (sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceModule: "finance", sourceId } }, include: { entry: true }, orderBy: [{ entry: { sourceVersion: "asc" } }, { debitCentimes: "desc" }] })).map((l) => [
    l.entry.sourceVersion,
    l.entry.journal,
    l.entry.day.toISOString().slice(0, 10),
    l.account,
    l.debitCentimes,
    l.creditCentimes,
    l.treasuryId,
  ]);
const entriesOf = (id: string) => db.journalEntry.count({ where: { sourceModule: "finance", sourceId: { startsWith: `asset:${id}:` } } });

describe("fixed assets (SPEC-finance FC1, T102)", () => {
  let owner: TenantContext, cashBook: TenantContext, other: TenantContext;
  const [box, bank, otherBank, cashBookBox, cashBookBank] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const [farm, house, otherHouse] = [uuidv7(), uuidv7(), uuidv7()];

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [owner, cashBook] = await twoTenants();
    other = await tenant("+212600000003", "Ferme C");
    expect(await changeAccountingChoices(owner, (await listLegalEntities(owner))[0].id, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    // Another organisation, VAT-registered and without the PCA (FN2: the CGNC accounts).
    expect(await changeAccountingChoices(other, (await listLegalEntities(other))[0].id, { books: "ledger", pcaOverlay: false, fiscalYearStartMonth: 1, vatRegistered: true })).toMatchObject({ ok: true });
    await db.treasuryAccount.createMany({
      data: [
        { id: box, organizationId: owner.organizationId, kind: "cash", name: "Caisse ferme" },
        { id: bank, organizationId: owner.organizationId, kind: "bank", name: "Banque Populaire" },
        { id: otherBank, organizationId: other.organizationId, kind: "bank", name: "CIH" },
        { id: cashBookBox, organizationId: cashBook.organizationId, kind: "cash", name: "Caisse" },
        { id: cashBookBank, organizationId: cashBook.organizationId, kind: "bank", name: "Crédit Agricole" },
      ],
    });
    const place = { region: "Casablanca-Settat", province: "Berrechid", commune: "Had Soualem" };
    await db.farm.create({ data: { id: farm, organizationId: owner.organizationId, name: "Ferme Sud", ...place } });
    await db.house.create({ data: { id: house, organizationId: owner.organizationId, farmId: farm, name: "Bâtiment 1", areaM2: 1000, capacity: 10000, type: "closed" } });
    const otherFarm = uuidv7();
    await db.farm.create({ data: { id: otherFarm, organizationId: other.organizationId, name: "Ferme C", ...place } });
    await db.house.create({ data: { id: otherHouse, organizationId: other.organizationId, farmId: otherFarm, name: "B1", areaM2: 1000, capacity: 10000, type: "open" } });
  });

  it("posts each acquisition method's FC1 entry once, on its day; an asset in the opening balance posts nothing", async () => {
    const methods = [["cash", box, "CA", "5161"], ["transfer", bank, "BQ", "5141"], ["cheque", bank, "BQ", "5141"], ["credit", null, "OD", "4481"]] as const;
    for (const [paidWith, treasuryId, journal, account] of methods) {
      const a = generator({ paidWith, treasuryId, houseId: house });
      expect(await createFixedAsset(owner, a, clock), paidWith).toEqual({ ok: true, value: undefined });
      expect(await createFixedAsset(owner, a, clock), paidWith).toEqual({ ok: true, value: undefined }); // the same form again
      expect(await linesOf(`asset:${a.id}:acq`), paidWith).toEqual([
        [1, journal, "2026-09-18", "23321", 4_735_000n, 0n, null],
        [1, journal, "2026-09-18", account, 0n, 4_735_000n, treasuryId],
      ]);
      expect(await db.fixedAsset.findUnique({ where: { id: a.id } })).toMatchObject({ farmId: farm, houseId: house, costCentimes: 4_735_000n, paidWith });
      expect(await db.auditEvent.count({ where: { entity: "FixedAsset", entityId: a.id, action: "create" } })).toBe(1);
    }

    // Bought before Dawra: its cost and accumulated depreciation are in the opening entry (FCX3), typed by hand.
    const truck = { ...generator({ label: "Camion", category: "transport", acquiredOn: "2024-01-10", inServiceOn: "2024-01-10", amountCentimes: "1200000", lifeMonths: 60 }), paidWith: null, opening: { on: "2026-01-01", accumulatedCentimes: "480000" } };
    expect(await createFixedAsset(owner, truck, clock)).toEqual({ ok: true, value: undefined });
    expect(await entriesOf(truck.id)).toBe(0);
    const register = await assetRegister(owner, clock);
    if (!register.ok) throw new Error(register.error);
    expect(register.value.assets.find((x) => x.id === truck.id)?.schedule.map((y) => [y.from.slice(0, 4), y.charge, y.accumulated])).toEqual([
      ["2026", 240_000n, 720_000n],
      ["2027", 240_000n, 960_000n],
      ["2028", 240_000n, 1_200_000n],
    ]);
    expect(await createFixedAsset(owner, { ...truck, id: uuidv7(), paidWith: "cash" }, clock)).toEqual({ ok: false, error: "INVALID_INPUT" }); // paid, or opening: not both
    expect(await createFixedAsset(owner, { ...truck, id: uuidv7(), opening: null }, clock)).toEqual({ ok: false, error: "INVALID_INPUT" });
  });

  it("keeps a VAT-registered entity's VAT on 34551 and lands PCA accounts on their CGNC account with the PCA off", async () => {
    const a = generator({ category: "installation", amountCentimes: "5682000", vatCentimes: "947000", paidWith: "transfer", treasuryId: otherBank });
    expect(await createFixedAsset(other, a, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${a.id}:acq`)).toEqual([
      [1, "BQ", "2026-09-18", "2331", 4_735_000n, 0n, null], // 233111 → 2331 without the PCA
      [1, "BQ", "2026-09-18", "34551", 947_000n, 0n, null],
      [1, "BQ", "2026-09-18", "5141", 0n, 5_682_000n, otherBank],
    ]);
    expect(await db.fixedAsset.findUnique({ where: { id: a.id } })).toMatchObject({ amountCentimes: 5_682_000n, vatCentimes: 947_000n, costCentimes: 4_735_000n });
  });

  it("requires a life above zero, never prefilled; land has none and no schedule", async () => {
    for (const lifeMonths of [null, 0]) expect(await createFixedAsset(owner, generator({ lifeMonths }), clock)).toEqual({ ok: false, error: "LIFE_REQUIRED" });
    expect(await createFixedAsset(owner, generator({ lifeMonths: undefined }), clock)).toEqual({ ok: false, error: "INVALID_INPUT" }); // not even sent
    expect(await createFixedAsset(owner, generator({ category: "land", lifeMonths: 240 }), clock)).toEqual({ ok: false, error: "LAND_NOT_DEPRECIATED" });
    const land = generator({ label: "Terrain", category: "land", lifeMonths: null, amountCentimes: "30000000" });
    expect(await createFixedAsset(owner, land, clock)).toEqual({ ok: true, value: undefined });
    expect((await linesOf(`asset:${land.id}:acq`)).map((l) => [l[3], l[4], l[5]])).toEqual([["23111", 30_000_000n, 0n], ["5161", 0n, 30_000_000n]]);
    const register = await assetRegister(owner, clock);
    if (!register.ok) throw new Error(register.error);
    expect(register.value.assets.find((x) => x.id === land.id)).toMatchObject({ lifeMonths: null, schedule: [], accumulated: 0n });
  });

  it("disposes of §7.1 A's generator on 15 Mar 2028: the 2028 depreciation, the exit at cost and the price on 7513", async () => {
    const a = generator();
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    const sale = { assetId: a.id, day: "2028-03-15", priceCentimes: "3000000", receivedIn: "bank", treasuryId: bank };
    expect(await disposeFixedAsset(owner, { ...sale, treasuryId: box }, clock)).toEqual({ ok: false, error: "INVALID_INPUT" }); // a cash box isn't a bank
    expect(await disposeFixedAsset(owner, sale, clock)).toEqual({ ok: true, value: undefined });
    expect(await disposeFixedAsset(owner, sale, clock)).toEqual({ ok: true, value: undefined }); // the same form again
    expect(await linesOf(`asset:${a.id}:disposal`)).toEqual([
      [1, "OD", "2028-03-15", "61933", 112_738n, 0n, null], // cumulative(18) − cumulative(16) = 1 014 643 − 901 905
      [1, "OD", "2028-03-15", "28332", 0n, 112_738n, null],
      [2, "OD", "2028-03-15", "6513", 3_720_357n, 0n, null], // 37 203,57
      [2, "OD", "2028-03-15", "28332", 1_014_643n, 0n, null], // 10 146,43
      [2, "OD", "2028-03-15", "23321", 0n, 4_735_000n, null],
      [3, "OD", "2028-03-15", "5141", 3_000_000n, 0n, bank],
      [3, "OD", "2028-03-15", "7513", 0n, 3_000_000n, null],
    ]);
    expect(await disposeFixedAsset(owner, { ...sale, priceCentimes: "0" }, clock)).toEqual({ ok: false, error: "ALREADY_DISPOSED" });
    expect(await db.fixedAsset.findUnique({ where: { id: a.id } })).toMatchObject({ disposedOn: new Date("2028-03-15T00:00:00Z"), disposalPriceCentimes: 3_000_000n });
    const register = await assetRegister({ ...owner, role: "accountant" }, clock);
    if (!register.ok) throw new Error(register.error);
    const view = register.value.assets.find((x) => x.id === a.id)!;
    expect(view.schedule.map((y) => [y.from.slice(0, 4), y.charge, y.toDisposal])).toEqual([["2026", 225_476n, false], ["2027", 676_429n, false], ["2028", 112_738n, true]]);
    expect(view.accumulated).toBe(1_014_643n);
    expect(await updateFixedAsset(owner, { assetId: a.id, lifeMonths: 96, residualCentimes: "0" })).toEqual({ ok: false, error: "ALREADY_DISPOSED" });

    const scrapped = generator({ label: "Ventilateur", inServiceOn: "2027-01-05", acquiredOn: "2027-01-05" });
    expect(await createFixedAsset(owner, scrapped, clock)).toEqual({ ok: true, value: undefined });
    expect(await disposeFixedAsset(owner, { assetId: scrapped.id, day: "2026-12-31", priceCentimes: "0", receivedIn: "cash", treasuryId: null }, clock)).toEqual({ ok: false, error: "DISPOSAL_BEFORE_IN_SERVICE" });
    expect(await disposeFixedAsset(owner, { assetId: scrapped.id, day: "2028-06-15", priceCentimes: "0", receivedIn: "cash", treasuryId: null }, clock)).toEqual({ ok: true, value: undefined });
    expect((await linesOf(`asset:${scrapped.id}:disposal`)).map((l) => l[0])).toEqual([1, 1, 2, 2, 2]); // no price, no entry for it
  });

  it("pays an asset bought on credit later, D 4481 / C the cash box or the bank, up to what is owed", async () => {
    const a = generator({ paidWith: "credit", amountCentimes: "1000000" });
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    const payment = { id: uuidv7(), assetId: a.id, day: "2026-10-05", amountCentimes: "400000", paidWith: "cash", treasuryId: box };
    expect(await payFixedAsset(owner, payment, clock)).toEqual({ ok: true, value: undefined });
    expect(await payFixedAsset(owner, payment, clock)).toEqual({ ok: true, value: undefined }); // the same form again
    expect(await linesOf(`asset:${a.id}:pay:${payment.id}`)).toEqual([[1, "CA", "2026-10-05", "4481", 400_000n, 0n, null], [1, "CA", "2026-10-05", "5161", 0n, 400_000n, box]]);
    expect(await payFixedAsset(owner, { ...payment, id: uuidv7(), amountCentimes: "600001" }, clock)).toEqual({ ok: false, error: "PAID_MORE_THAN_OWED" });
    expect(await payFixedAsset(owner, { ...payment, id: uuidv7(), amountCentimes: "600000", paidWith: "cheque", treasuryId: bank }, clock)).toEqual({ ok: true, value: undefined });
    const register = await assetRegister(owner, clock);
    if (!register.ok) throw new Error(register.error);
    expect(register.value.assets.find((x) => x.id === a.id)?.owed).toBe(0n);
    const paidCash = generator();
    expect(await createFixedAsset(owner, paidCash, clock)).toEqual({ ok: true, value: undefined });
    expect(await payFixedAsset(owner, { ...payment, id: uuidv7(), assetId: paidCash.id }, clock)).toEqual({ ok: false, error: "INVALID_INPUT" }); // nothing owed
  });

  it("FQ23 (PCA pp. 77, 107): owes it on 1486 when the last payment is more than 12 months away, else on 4481; payments debit that account", async () => {
    const forecast = async () => {
      const f = await cashForecast(owner, clock);
      if (!f.ok) throw new Error(f.error);
      return f.value.weeks[0].outCentimes;
    };
    const owedBefore = await forecast();
    const long = generator({ label: "Poulailler", paidWith: "credit", amountCentimes: "1000000", acquiredOn: "2026-10-01", inServiceOn: "2026-10-01", lastPaymentOn: "2027-10-02" });
    const year = generator({ label: "Silo", paidWith: "credit", amountCentimes: "500000", acquiredOn: "2026-10-01", inServiceOn: "2026-10-01", lastPaymentOn: "2027-10-01" }); // 12 months exactly
    expect(await createFixedAsset(owner, long, clock)).toEqual({ ok: true, value: undefined });
    expect(await createFixedAsset(owner, year, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${long.id}:acq`)).toEqual([[1, "OD", "2026-10-01", "23321", 1_000_000n, 0n, null], [1, "OD", "2026-10-01", "1486", 0n, 1_000_000n, null]]);
    expect(await linesOf(`asset:${year.id}:acq`)).toEqual([[1, "OD", "2026-10-01", "23321", 500_000n, 0n, null], [1, "OD", "2026-10-01", "4481", 0n, 500_000n, null]]);
    const payment = { id: uuidv7(), assetId: long.id, day: "2026-11-05", amountCentimes: "300000", paidWith: "transfer", treasuryId: bank };
    expect(await payFixedAsset(owner, payment, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${long.id}:pay:${payment.id}`)).toEqual([[1, "BQ", "2026-11-05", "1486", 300_000n, 0n, null], [1, "BQ", "2026-11-05", "5141", 0n, 300_000n, bank]]);
    expect(await payFixedAsset(owner, { ...payment, id: uuidv7(), amountCentimes: "700001" }, clock)).toEqual({ ok: false, error: "PAID_MORE_THAN_OWED" });
    const register = await assetRegister(owner, clock);
    if (!register.ok) throw new Error(register.error);
    expect(register.value.assets.filter((x) => x.id === long.id || x.id === year.id).map((x) => [x.label, x.lastPaymentOn, x.debtAccount, x.owed])).toEqual([
      ["Poulailler", "2027-10-02", "1486", 700_000n],
      ["Silo", "2027-10-01", "4481", 500_000n],
    ]);
    expect((await forecast()) - owedBefore).toBe(1_200_000n); // the cash schedule counts both accounts
    // A term only for a credit, never before the acquisition.
    expect(await createFixedAsset(owner, generator({ lastPaymentOn: "2027-10-02" }), clock)).toEqual({ ok: false, error: "INVALID_INPUT" });
    expect(await createFixedAsset(owner, generator({ paidWith: "credit", lastPaymentOn: "2026-09-17" }), clock)).toEqual({ ok: false, error: "INVALID_INPUT" });
  });

  it("changes the life and the residual value only, checked as at registration", async () => {
    const a = generator();
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    expect(await updateFixedAsset(owner, { assetId: a.id, lifeMonths: 0, residualCentimes: "0" })).toEqual({ ok: false, error: "LIFE_REQUIRED" });
    expect(await updateFixedAsset(owner, { assetId: a.id, lifeMonths: 60, residualCentimes: "4735001" })).toEqual({ ok: false, error: "RESIDUAL_ABOVE_COST" });
    expect(await updateFixedAsset(owner, { assetId: a.id, lifeMonths: 60, residualCentimes: "35000" })).toEqual({ ok: true, value: undefined });
    expect(await db.fixedAsset.findUnique({ where: { id: a.id } })).toMatchObject({ lifeMonths: 60, residualCentimes: 35_000n, costCentimes: 4_735_000n });
    expect(await db.auditEvent.findFirst({ where: { entity: "FixedAsset", entityId: a.id, action: "update" } })).toMatchObject({
      before: { lifeMonths: 84, residualCentimes: "0" },
      after: { lifeMonths: 60, residualCentimes: "35000" },
    });
  });

  it("refuses an entry in a locked month with the reason, and writes nothing", async () => {
    const entity = (await listLegalEntities(owner))[0].id;
    expect(await setPeriodLocked(owner, entity, "2027-02", true)).toEqual({ ok: true, value: undefined });
    const a = generator({ acquiredOn: "2027-02-10", inServiceOn: "2027-02-10" });
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: false, error: "PERIOD_LOCKED" });
    expect(await db.fixedAsset.count({ where: { id: a.id } })).toBe(0);
    const b = generator();
    expect(await createFixedAsset(owner, b, clock)).toEqual({ ok: true, value: undefined });
    expect(await disposeFixedAsset(owner, { assetId: b.id, day: "2027-02-20", priceCentimes: "100000", receivedIn: "cash", treasuryId: box }, clock)).toEqual({ ok: false, error: "PERIOD_LOCKED" });
    expect(await db.journalEntry.count({ where: { sourceId: `asset:${b.id}:disposal` } })).toBe(0); // not in March either
    expect(await db.fixedAsset.findUnique({ where: { id: b.id } })).toMatchObject({ disposedOn: null });
    expect(await setPeriodLocked(owner, entity, "2027-02", false)).toEqual({ ok: true, value: undefined });
  });

  it("shows its entries in the books and the treasury, though their source key isn't an expense's id", async () => {
    const books = await readBooks(owner, "2026-09");
    if (!books.ok) throw new Error(books.error);
    expect(books.value.journals?.find((j) => j.journal === "CA")?.entries.some((e) => e.label === "Acquisition : Groupe électrogène")).toBe(true);
    const treasury = await treasuryOverview(owner, "2026-09");
    if (!treasury.ok) throw new Error(treasury.error);
    expect(treasury.value.movements.find((m) => m.label === "Acquisition : Groupe électrogène" && m.treasuryId === box)).toMatchObject({ creditCentimes: 4_735_000n, receipt: undefined });
  });

  it("tags its acquisition, payment and disposal entries with its farm and house in the accountant's export (FN18)", async () => {
    const day = { acquiredOn: "2026-11-02", inServiceOn: "2026-11-02" };
    const inHouse = generator({ ...day, label: "Pondoir", paidWith: "credit", amountCentimes: "1000000", houseId: house });
    const onFarm = generator({ ...day, label: "Citerne", farmId: farm });
    for (const a of [inHouse, onFarm]) expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    expect(await payFixedAsset(owner, { id: uuidv7(), assetId: inHouse.id, day: "2026-11-05", amountCentimes: "400000", paidWith: "cash", treasuryId: box }, clock)).toEqual({ ok: true, value: undefined });
    expect(await disposeFixedAsset(owner, { assetId: inHouse.id, day: "2026-11-20", priceCentimes: "500000", receivedIn: "cash", treasuryId: box }, clock)).toEqual({ ok: true, value: undefined });

    const exported = await exportBooks(owner, "2026-11");
    if (!exported.ok) throw new Error(exported.error);
    const rows = unzip(exported.value.zip).get("ecritures-2026-11.csv")!.split("\r\n");
    const rowsOf = async (id: string) => {
      const entries = await db.journalEntry.findMany({ where: { sourceModule: "finance", sourceId: { startsWith: `asset:${id}:` } }, select: { id: true } });
      return rows.filter((r) => entries.some((e) => r.includes(`;${e.id};`)));
    };
    const inHouseRows = await rowsOf(inHouse.id);
    expect(inHouseRows.length).toBeGreaterThanOrEqual(2 + 2 + 2); // acquisition, payment, disposal: two lines each at least
    expect(inHouseRows.every((r) => r.endsWith(";;Ferme Sud;Bâtiment 1;"))).toBe(true); // no party, no batch
    const onFarmRows = await rowsOf(onFarm.id);
    expect(onFarmRows).toHaveLength(2);
    expect(onFarmRows.every((r) => r.endsWith(";;Ferme Sud;;"))).toBe(true);
  });

  it("posts a cash_book entity's assets as a ledger entity's: its cash book shows the payments as dépenses and the price as a recette (FQ27)", async () => {
    const cashBookRows = async (month: string) => {
      const books = await readBooks(cashBook, month);
      if (!books.ok) throw new Error(books.error);
      return books.value.cashBook.rows.map((r) => [r.day, r.label, r.account, r.counterAccounts, r.receipt, r.expense]);
    };
    // Paid in cash: FC1's entry, as a ledger entity's; the cash book shows the dépense on its day.
    const a = generator({ treasuryId: cashBookBox });
    expect(await createFixedAsset(cashBook, a, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${a.id}:acq`)).toEqual([
      [1, "CA", "2026-09-18", "23321", 4_735_000n, 0n, null],
      [1, "CA", "2026-09-18", "5161", 0n, 4_735_000n, cashBookBox],
    ]);
    expect(await cashBookRows("2026-09")).toEqual([["2026-09-18", "Acquisition : Groupe électrogène", "5161", ["23321"], 0n, 4_735_000n]]);
    // By transfer or issued cheque: BQ, C 5141, as a ledger entity's.
    for (const [paidWith, label] of [["transfer", "Abreuvoirs"], ["cheque", "Pondoirs"]]) {
      const x = generator({ label, paidWith, treasuryId: cashBookBank, amountCentimes: "100000", acquiredOn: "2026-12-01", inServiceOn: "2026-12-01" });
      expect(await createFixedAsset(cashBook, x, clock), paidWith).toEqual({ ok: true, value: undefined });
      expect(await linesOf(`asset:${x.id}:acq`), paidWith).toEqual([[1, "BQ", "2026-12-01", "23321", 100_000n, 0n, null], [1, "BQ", "2026-12-01", "5141", 0n, 100_000n, cashBookBank]]);
    }
    expect((await cashBookRows("2026-12")).map((r) => [r[1], r[2], r[5]])).toEqual([
      ["Acquisition : Abreuvoirs", "5141", 100_000n],
      ["Acquisition : Pondoirs", "5141", 100_000n],
    ]);

    // On credit: 4481 (1486 beyond 12 months); nothing in the cash book until a payment, each a dépense, up to what is owed.
    const silo = generator({ label: "Silo", paidWith: "credit", amountCentimes: "1200000", acquiredOn: "2026-10-01", inServiceOn: "2026-10-01" });
    const long = generator({ label: "Bâtiment", category: "building", paidWith: "credit", amountCentimes: "900000", acquiredOn: "2026-10-01", inServiceOn: "2026-10-01", lastPaymentOn: "2027-10-02", lifeMonths: 240 });
    expect(await createFixedAsset(cashBook, silo, clock)).toEqual({ ok: true, value: undefined });
    expect(await createFixedAsset(cashBook, long, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${silo.id}:acq`)).toEqual([[1, "OD", "2026-10-01", "23321", 1_200_000n, 0n, null], [1, "OD", "2026-10-01", "4481", 0n, 1_200_000n, null]]);
    expect(await linesOf(`asset:${long.id}:acq`)).toEqual([[1, "OD", "2026-10-01", "23211", 900_000n, 0n, null], [1, "OD", "2026-10-01", "1486", 0n, 900_000n, null]]);
    expect(await cashBookRows("2026-10")).toEqual([]);
    const payment = { id: uuidv7(), assetId: silo.id, day: "2026-11-05", amountCentimes: "500000", paidWith: "transfer", treasuryId: cashBookBank };
    expect(await payFixedAsset(cashBook, payment, clock)).toEqual({ ok: true, value: undefined });
    expect(await payFixedAsset(cashBook, payment, clock)).toEqual({ ok: true, value: undefined }); // the same form again
    expect(await linesOf(`asset:${silo.id}:pay:${payment.id}`)).toEqual([[1, "BQ", "2026-11-05", "4481", 500_000n, 0n, null], [1, "BQ", "2026-11-05", "5141", 0n, 500_000n, cashBookBank]]);
    expect(await payFixedAsset(cashBook, { ...payment, id: uuidv7(), amountCentimes: "700001" }, clock)).toEqual({ ok: false, error: "PAID_MORE_THAN_OWED" });
    const rest = { ...payment, id: uuidv7(), day: "2026-11-20", amountCentimes: "700000", paidWith: "cash", treasuryId: cashBookBox };
    expect(await payFixedAsset(cashBook, rest, clock)).toEqual({ ok: true, value: undefined });
    expect(await payFixedAsset(cashBook, { ...payment, id: uuidv7(), amountCentimes: "1" }, clock)).toEqual({ ok: false, error: "PAID_MORE_THAN_OWED" }); // paid off
    const longPayment = { id: uuidv7(), assetId: long.id, day: "2026-11-20", amountCentimes: "300000", paidWith: "transfer", treasuryId: cashBookBank };
    expect(await payFixedAsset(cashBook, longPayment, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${long.id}:pay:${longPayment.id}`)).toEqual([[1, "BQ", "2026-11-20", "1486", 300_000n, 0n, null], [1, "BQ", "2026-11-20", "5141", 0n, 300_000n, cashBookBank]]);
    expect(await cashBookRows("2026-11")).toEqual([
      ["2026-11-05", "Paiement : Silo", "5141", ["4481"], 0n, 500_000n],
      ["2026-11-20", "Paiement : Silo", "5161", ["4481"], 0n, 700_000n],
      ["2026-11-20", "Paiement : Bâtiment", "5141", ["1486"], 0n, 300_000n],
    ]);

    // Disposed of with its price: no depreciation (no close run, FCX4), the asset leaves at its cost; the price, a recette.
    expect(await disposeFixedAsset(cashBook, { assetId: a.id, day: "2028-03-15", priceCentimes: "3000000", receivedIn: "cash", treasuryId: cashBookBox }, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${a.id}:disposal`)).toEqual([
      [2, "OD", "2028-03-15", "6513", 4_735_000n, 0n, null],
      [2, "OD", "2028-03-15", "23321", 0n, 4_735_000n, null],
      [3, "OD", "2028-03-15", "5161", 3_000_000n, 0n, cashBookBox],
      [3, "OD", "2028-03-15", "7513", 0n, 3_000_000n, null],
    ]);
    expect(await cashBookRows("2028-03")).toEqual([["2028-03-15", "Prix de cession : Groupe électrogène", "5161", ["7513"], 3_000_000n, 0n]]);

    // The balances the platform shows: no opening balance typed, so each account starts at 0.
    const treasury = await treasuryOverview(cashBook, "2028-03");
    if (!treasury.ok) throw new Error(treasury.error);
    expect(treasury.value.accounts.map((x) => [x.name, x.balanceCentimes])).toEqual([
      ["Caisse", -4_735_000n - 700_000n + 3_000_000n],
      ["Crédit Agricole", -500_000n - 300_000n - 200_000n],
    ]);
    expect(treasury.value.unassignedCentimes).toBe(0n);
    const mine = await assetRegister(cashBook, clock);
    if (!mine.ok) throw new Error(mine.error);
    expect(mine.value.books).toBe("cash_book");
    expect(mine.value.assets.map((x) => [x.label, x.owed])).toEqual([
      ["Groupe électrogène", 0n],
      ["Bâtiment", 600_000n],
      ["Silo", 0n],
      ["Abreuvoirs", 0n],
      ["Pondoirs", 0n],
    ]);
    expect(await postPending(cashBook)).toBe(0); // nothing left to post

    // An asset in the opening balance still posts nothing; disposed of, its price only (it was never on the books).
    const truck = { ...generator({ label: "Camion", category: "transport", acquiredOn: "2024-01-10", inServiceOn: "2024-01-10", amountCentimes: "1200000", lifeMonths: 60 }), paidWith: null, opening: { on: "2026-01-01", accumulatedCentimes: "480000" } };
    expect(await createFixedAsset(cashBook, truck, clock)).toEqual({ ok: true, value: undefined });
    expect(await entriesOf(truck.id)).toBe(0);
    expect(await disposeFixedAsset(cashBook, { assetId: truck.id, day: "2028-04-02", priceCentimes: "500000", receivedIn: "bank", treasuryId: cashBookBank }, clock)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(`asset:${truck.id}:disposal`)).toEqual([[3, "OD", "2028-04-02", "5141", 500_000n, 0n, cashBookBank], [3, "OD", "2028-04-02", "7513", 0n, 500_000n, null]]);

    // The same schedule as a ledger entity's, for the same asset.
    const ledger = generator();
    expect(await createFixedAsset(owner, ledger, clock)).toEqual({ ok: true, value: undefined });
    expect(await disposeFixedAsset(owner, { assetId: ledger.id, day: "2028-03-15", priceCentimes: "3000000", receivedIn: "cash", treasuryId: null }, clock)).toEqual({ ok: true, value: undefined });
    const [after, theirs] = await Promise.all([assetRegister(cashBook, clock), assetRegister(owner, clock)]);
    if (!after.ok || !theirs.ok) throw new Error("register");
    const schedule = after.value.assets.find((x) => x.id === a.id)!.schedule;
    expect(schedule.map((y) => y.charge)).toEqual([225_476n, 676_429n, 112_738n]);
    expect(schedule).toEqual(theirs.value.assets.find((x) => x.id === ledger.id)!.schedule);
  });

  it("posts the assets a cash_book entity registered before they posted, once: on their own day, or in the first open month (FQ27, FN5)", async () => {
    const late = await tenant("+212600000004", "Ferme D");
    const entityId = (await listLegalEntities(late))[0].id;
    const [lateBox, lateBank] = [uuidv7(), uuidv7()];
    await db.treasuryAccount.createMany({
      data: [
        { id: lateBox, organizationId: late.organizationId, kind: "cash", name: "Caisse" },
        { id: lateBank, organizationId: late.organizationId, kind: "bank", name: "Banque" },
      ],
    });
    await db.$executeRaw`INSERT INTO "SyncVersion" ("organizationId", version) VALUES (${late.organizationId}::uuid, 1) ON CONFLICT DO NOTHING`; // its farms logged changes
    // What the register wrote before, with no entry: the row and its audit (FixedAsset create, dispose).
    const legacy = async (id: string, row: object, created: object, disposed?: object) => {
      await db.fixedAsset.create({ data: { id, organizationId: late.organizationId, legalEntityId: entityId, createdBy: late.userId, ...row } as Parameters<typeof db.fixedAsset.create>[0]["data"] });
      await db.auditEvent.create({ data: { organizationId: late.organizationId, userId: late.userId, entity: "FixedAsset", entityId: id, action: "create", after: created } });
      if (disposed) await db.auditEvent.create({ data: { organizationId: late.organizationId, userId: late.userId, entity: "FixedAsset", entityId: id, action: "dispose", after: disposed } });
    };
    const d = (day: string) => new Date(`${day}T00:00:00Z`);
    const base = { category: "equipment", acquiredOn: d("2026-09-18"), inServiceOn: d("2026-09-18"), amountCentimes: 4_735_000n, costCentimes: 4_735_000n, lifeMonths: 84 };
    const [sold, owed, opening, scrapped] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    await legacy(sold, { ...base, label: "Groupe électrogène", paidWith: "cash", disposedOn: d("2028-03-15"), disposalPriceCentimes: 3_000_000n }, { treasuryId: lateBox }, { receivedIn: "bank", treasuryId: lateBank });
    await legacy(owed, { ...base, label: "Silo", paidWith: "credit", acquiredOn: d("2026-10-01"), inServiceOn: d("2026-10-01"), amountCentimes: 1_200_000n, costCentimes: 1_200_000n }, { treasuryId: null });
    const openingRow = { ...base, paidWith: null, openingOn: d("2026-01-01"), disposedOn: d("2028-04-02") };
    await legacy(opening, { ...openingRow, label: "Camion", disposalPriceCentimes: 500_000n }, { treasuryId: null }, { receivedIn: "cash", treasuryId: lateBox });
    await legacy(scrapped, { ...openingRow, label: "Pondoir", disposalPriceCentimes: 0n }, { treasuryId: null }, { receivedIn: "cash", treasuryId: null });
    expect(await setPeriodLocked(late, entityId, "2026-09", true)).toEqual({ ok: true, value: undefined }); // its month, locked since

    expect(await postPending(late)).toBe(5);
    expect(await linesOf(`asset:${sold}:acq`)).toEqual([[1, "CA", "2026-10-01", "23321", 4_735_000n, 0n, null], [1, "CA", "2026-10-01", "5161", 0n, 4_735_000n, lateBox]]); // first open month
    expect(await linesOf(`asset:${sold}:disposal`)).toEqual([
      [2, "OD", "2028-03-15", "6513", 4_735_000n, 0n, null],
      [2, "OD", "2028-03-15", "23321", 0n, 4_735_000n, null],
      [3, "OD", "2028-03-15", "5141", 3_000_000n, 0n, lateBank],
      [3, "OD", "2028-03-15", "7513", 0n, 3_000_000n, null],
    ]);
    expect(await linesOf(`asset:${owed}:acq`)).toEqual([[1, "OD", "2026-10-01", "23321", 1_200_000n, 0n, null], [1, "OD", "2026-10-01", "4481", 0n, 1_200_000n, null]]);
    expect(await linesOf(`asset:${opening}:disposal`)).toEqual([[3, "OD", "2028-04-02", "5161", 500_000n, 0n, lateBox], [3, "OD", "2028-04-02", "7513", 0n, 500_000n, null]]);
    expect(await entriesOf(scrapped)).toBe(0);
    // Run again (a read of the books, the scheduler): nothing posted twice.
    const books = await readBooks(late, "2026-10");
    if (!books.ok) throw new Error(books.error);
    expect(books.value.cashBook.rows.map((r) => [r.day, r.label, r.expense])).toEqual([["2026-10-01", "Acquisition : Groupe électrogène", 4_735_000n]]);
    expect(await postPending(late)).toBe(0);
    expect(await db.journalEntry.count({ where: { organizationId: late.organizationId } })).toBe(5);
    // Its debt can now be paid, up to what is owed.
    expect(await payFixedAsset(late, { id: uuidv7(), assetId: owed, day: "2026-11-05", amountCentimes: "1200001", paidWith: "cash", treasuryId: lateBox }, clock)).toEqual({ ok: false, error: "PAID_MORE_THAN_OWED" });
  });

  it("is the owner's to write; the manager and the accountant read; workers and other organisations get nothing", async () => {
    const a = generator({ houseId: house });
    for (const role of ["manager", "accountant", "worker"] as const) {
      const ctx = { ...owner, role };
      expect(await createFixedAsset(ctx, a, clock), role).toEqual({ ok: false, error: "FORBIDDEN" });
      expect(await updateFixedAsset(ctx, { assetId: a.id, lifeMonths: 60, residualCentimes: "0" }), role).toEqual({ ok: false, error: "FORBIDDEN" });
      expect(await payFixedAsset(ctx, { id: uuidv7(), assetId: a.id, day: "2026-10-05", amountCentimes: "1", paidWith: "cash", treasuryId: null }, clock), role).toEqual({ ok: false, error: "FORBIDDEN" });
      expect(await disposeFixedAsset(ctx, { assetId: a.id, day: "2028-01-05", priceCentimes: "0", receivedIn: "cash", treasuryId: null }, clock), role).toEqual({ ok: false, error: "FORBIDDEN" });
      expect(await attachFixedAssetReceipt(ctx, a.id, uuidv7()), role).toEqual({ ok: false, error: "FORBIDDEN" });
    }
    expect(await entriesOf(a.id)).toBe(0);
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    for (const role of ["manager", "accountant"] as const) {
      const read = await assetRegister({ ...owner, role }, clock);
      if (!read.ok) throw new Error(read.error);
      expect(read.value.assets.find((x) => x.id === a.id)?.place, role).toBe("Ferme Sud · Bâtiment 1");
      expect(read.value.farms, role).toBeUndefined(); // the forms are the owner's
    }
    expect(await assetRegister({ ...owner, role: "worker" }, clock)).toEqual({ ok: false, error: "FORBIDDEN" });

    // Another organisation sees none of it, and can't reach it by id, nor use this organisation's house or bank.
    const theirs = await assetRegister(other, clock);
    if (!theirs.ok) throw new Error(theirs.error);
    expect(theirs.value.assets.some((x) => x.id === a.id)).toBe(false);
    expect(theirs.value.farms?.map((f) => f.name)).toEqual(["Ferme C"]);
    expect(await createFixedAsset(other, a, clock)).toEqual({ ok: false, error: "ALREADY_EXISTS" });
    expect(await updateFixedAsset(other, { assetId: a.id, lifeMonths: 60, residualCentimes: "0" })).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await disposeFixedAsset(other, { assetId: a.id, day: "2028-01-05", priceCentimes: "0", receivedIn: "cash", treasuryId: null }, clock)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await payFixedAsset(other, { id: uuidv7(), assetId: a.id, day: "2026-10-05", amountCentimes: "1", paidWith: "cash", treasuryId: null }, clock)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await attachFixedAssetReceipt(other, a.id, uuidv7())).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await createFixedAsset(other, generator({ houseId: house }), clock)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await createFixedAsset(owner, generator({ houseId: otherHouse }), clock)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await createFixedAsset(other, generator({ paidWith: "transfer", treasuryId: bank }), clock)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await db.fixedAsset.findUnique({ where: { id: a.id } })).toMatchObject({ organizationId: owner.organizationId, lifeMonths: 84, disposedOn: null });
  });

  it("attaches the invoice once, to the organisation's own asset (ADR-011)", async () => {
    const a = generator();
    expect(await createFixedAsset(owner, a, clock)).toEqual({ ok: true, value: undefined });
    const file = uuidv7();
    expect(await attachFixedAssetReceipt(owner, a.id, file)).toEqual({ ok: true, value: undefined });
    expect(await attachFixedAssetReceipt(owner, a.id, uuidv7())).toEqual({ ok: false, error: "FILE_ALREADY_ATTACHED" });
    const register = await assetRegister(owner, clock);
    if (!register.ok) throw new Error(register.error);
    expect(register.value.assets.find((x) => x.id === a.id)?.receiptFileId).toBe(file);
  });
});
