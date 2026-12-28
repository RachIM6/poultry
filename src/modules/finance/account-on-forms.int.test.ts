import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { addFarmDays, farmDayOf } from "@/lib/kernel/farm-day";
import type { PushedMutation } from "@/lib/sync/protocol";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { checkTreasuryChoice, postPending, treasuryOverview } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { EGG_MUTATIONS as E } from "@/modules/eggs/schema";
import { INVENTORY_MUTATIONS as I } from "@/modules/inventory/schema";
import { SALES_MUTATIONS as S } from "@/modules/sales/schema";
import { attendanceId, payPaymentId, WORKFORCE_MUTATIONS as W } from "@/modules/workforce/schema";
import { twoTenants } from "@/test/tenant";

// SPEC-finance §9 "Cash box or bank account on the forms" (T132): a sale, a purchase, a buyer's or a supplier's payment
// and wages paid name the cash box or bank account the money went through; none named, the default as before.
const m = (type: string, payload: unknown): PushedMutation => ({ id: uuidv7(), type, payload, createdAt: "2026-12-28T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: PushedMutation[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const today = farmDayOf(new Date());
const day = addFarmDays(today, -2);
const month = today.slice(0, 7);
const idOf = (x: PushedMutation) => (x.payload as { id: string }).id;
/** The 51xx lines a source posted, every version and reversal, oldest first: [account, debit, credit, treasury account]. */
const treasuryLines = async (sourceId: string) => {
  const ids = (await db.journalEntry.findMany({ where: { sourceId }, select: { id: true } })).map((e) => e.id);
  const lines = await db.journalLine.findMany({
    where: { account: { in: ["5141", "5161"] }, entry: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] } },
    orderBy: [{ entry: { createdAt: "asc" } }, { debitCentimes: "desc" }],
  });
  return lines.map((l) => [l.account, l.debitCentimes, l.creditCentimes, l.treasuryId]);
};

describe("the cash box or bank account chosen on the forms (SPEC-finance §9, T132)", () => {
  let a: TenantContext, b: TenantContext;
  const ids = {
    farm: uuidv7(), farm2: uuidv7(), house: uuidv7(), house2: uuidv7(), batch: uuidv7(), layers: uuidv7(), buyer: uuidv7(), supplier: uuidv7(), feed: uuidv7(),
    box1: uuidv7(), box2: uuidv7(), bankA: uuidv7(), bankB: uuidv7(), theirBank: uuidv7(), said: uuidv7(), omar: uuidv7(),
  };
  const sale = (over: object = {}) =>
    m(S.recordSale, { id: uuidv7(), batchId: ids.batch, buyerId: ids.buyer, day, birds: 10, farmWeightGrams: 20_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "cash", paidCentimes: "20000", instrument: null, ...over }); // 300,00 DH: 100,00 owed
  const headSale = (over: object = {}) =>
    m(S.recordHeadSale, { id: uuidv7(), batchId: ids.batch, buyerId: ids.buyer, day, lines: [{ item: "bird", birds: 5, pricePerHeadCentimes: "4000" }], farmWeightGrams: null, paymentMethod: "transfer", paidCentimes: "20000", instrument: null, ...over });
  const eggSale = (over: object = {}) =>
    m(S.recordEggSale, { id: uuidv7(), batchId: ids.layers, buyerId: ids.buyer, day: today, lines: [{ item: "ungraded", eggs: 60, unitPriceCentimes: "3000" }], paymentMethod: "cash", paidCentimes: "6000", instrument: null, ...over });
  const payment = (over: object = {}) => m(S.recordPayment, { id: uuidv7(), buyerId: ids.buyer, day, amountCentimes: "1000", method: "cash", instrument: null, ...over });
  const purchase = (over: object = {}) =>
    m(I.recordPurchase, { id: uuidv7(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: ids.feed, day, quantity: 100_000, unitPriceCentimes: "500", paidCentimes: "40000", paidMethod: "transfer", dueOn: null, ...over });
  const supplierPayment = (over: object = {}) => m(I.recordSupplierPayment, { id: uuidv7(), supplierId: ids.supplier, day, amountCentimes: "1000", method: "cash", instrument: null, ...over });
  const wages = (farmId: string, over: object = {}) => m(W.payWages, { farmId, month, day: today, paidFrom: "bank", ...over });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    await db.strain.createMany({ data: [{ id: "ross-308", name: "Ross 308" }, { id: "lohmann-brown", name: "Lohmann Brown", productionTypes: ["pullet", "layer"] }] });
    [a, b] = await twoTenants();
    const counts = { normal: 600, cracked: 0, dirty: 0, doubleYolk: 0, floor: 0, broken: 0 };
    const setup = [
      m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
      m("farm-registry.createFarm", { id: ids.farm2, name: "G", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
      m("farm-registry.createHouse", { id: ids.house, farmId: ids.farm, name: "B1", areaM2: 1000, capacity: 10000, type: "closed" }),
      m("farm-registry.createHouse", { id: ids.house2, farmId: ids.farm, name: "P1", areaM2: 1000, capacity: 6000, type: "closed" }),
      m("flock.placeBatch", { id: ids.batch, houseId: ids.house, strainId: "ross-308", placedOn: addFarmDays(today, -40), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null }),
      m("flock.placeBatch", { id: ids.layers, houseId: ids.house2, species: "layer", strainId: "lohmann-brown", placedOn: addFarmDays(today, -10), chicksPlaced: 6000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null, ageAtPlacementDays: 200 }),
      m(E.recordCollection, { id: uuidv7(), batchId: ids.layers, day: addFarmDays(today, -1), counts, sample: null }),
      m(S.createBuyer, { id: ids.buyer, name: "Hamid", phone: null, type: "trader" }),
      m(I.createSupplier, { id: ids.supplier, name: "Alf", phone: null }),
      m(I.createStockItem, { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Démarrage", unit: "kg", lot: null, expiresOn: null }),
      // two of each kind: box1 and bankA, created first, are the defaults (none marked)
      m("finance.createTreasuryAccount", { id: ids.box1, kind: "cash", name: "Caisse ferme" }),
      m("finance.createTreasuryAccount", { id: ids.bankA, kind: "bank", name: "Banque A" }),
      m("finance.createTreasuryAccount", { id: ids.box2, kind: "cash", name: "Caisse bureau" }),
      m("finance.createTreasuryAccount", { id: ids.bankB, kind: "bank", name: "Banque B" }),
      // one paid employee on each farm, for a month of wages each
      ...[[ids.said, ids.farm], [ids.omar, ids.farm2]].flatMap(([employee, farmId]) => [
        m(W.createEmployee, { id: employee, farmId, name: "E", job: "worker", phone: null, housedOnFarm: true, startedOn: "2026-01-01", leftOn: null, dailyWageCentimes: "15000", cnssNumber: null, houseIds: [] }),
        m(W.setAttendance, { id: attendanceId(employee, today), employeeId: employee, day: today, status: "present", arrivedAt: null }),
        m(W.validatePay, { farmId, month }),
      ]),
    ];
    expect(await statuses(a, ...setup)).toEqual(Array(setup.length).fill("applied"));
    expect(await statuses(b, m("finance.createTreasuryAccount", { id: ids.theirBank, kind: "bank", name: "Leur banque" }))).toEqual(["applied"]);
  });

  it("posts a sale's money on the account chosen, live, by the head or eggs; an older phone's on the default", async () => {
    const chosen = sale({ treasuryId: ids.box2 });
    const perHead = headSale({ treasuryId: ids.bankB });
    const eggs = eggSale({ treasuryId: ids.box2 });
    const older = sale(); // queued before T132: no treasuryId at all
    const none = sale({ treasuryId: null }); // "Par défaut"
    expect(await statuses(a, chosen, perHead, eggs, older, none)).toEqual(Array(5).fill("applied"));
    expect((await db.sale.findUniqueOrThrow({ where: { id: idOf(chosen) } })).treasuryId).toBe(ids.box2);
    await postPending(a);
    expect(await treasuryLines(idOf(chosen))).toEqual([["5161", 20_000n, 0n, ids.box2]]);
    expect(await treasuryLines(idOf(perHead))).toEqual([["5141", 20_000n, 0n, ids.bankB]]);
    expect(await treasuryLines(idOf(eggs))).toEqual([["5161", 6_000n, 0n, ids.box2]]);
    expect(await treasuryLines(idOf(older))).toEqual([["5161", 20_000n, 0n, ids.box1]]);
    expect(await treasuryLines(idOf(none))).toEqual([["5161", 20_000n, 0n, ids.box1]]);
  });

  it("refuses another organisation's account, the wrong kind, and an account where no money moves, saving nothing", async () => {
    const refused = [
      [sale({ treasuryId: ids.theirBank, paymentMethod: "transfer" }), "errors.NOT_FOUND"],
      [sale({ treasuryId: ids.box2, paymentMethod: "transfer" }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [sale({ treasuryId: ids.bankB, paymentMethod: "credit", paidCentimes: "0" }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [sale({ treasuryId: uuidv7() }), "errors.NOT_FOUND"],
      [headSale({ treasuryId: ids.box2 }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [eggSale({ treasuryId: ids.bankB }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [payment({ treasuryId: ids.theirBank, method: "transfer" }), "errors.NOT_FOUND"],
      [payment({ treasuryId: ids.bankB }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [payment({ treasuryId: ids.bankB, method: "cheque", instrument: { number: "1", dueOn: day } }), "errors.TREASURY_ACCOUNT_MISMATCH"], // a cheque received waits in the portfolio
      [purchase({ treasuryId: ids.theirBank }), "errors.NOT_FOUND"],
      [purchase({ treasuryId: ids.box2 }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [purchase({ treasuryId: ids.bankB, paidMethod: "bill" }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [supplierPayment({ treasuryId: ids.theirBank }), "errors.NOT_FOUND"],
      [supplierPayment({ treasuryId: ids.bankB }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [wages(ids.farm, { treasuryId: ids.theirBank }), "errors.NOT_FOUND"],
      [wages(ids.farm, { treasuryId: ids.box2 }), "errors.TREASURY_ACCOUNT_MISMATCH"],
    ] as const;
    expect(await statuses(a, ...refused.map(([x]) => x))).toEqual(refused.map(([, error]) => error));
    const tried = refused.map(([x]) => (x.payload as { id?: string }).id).filter((id) => id !== undefined);
    const where = { id: { in: tried } };
    expect([await db.sale.count({ where }), await db.buyerPayment.count({ where }), await db.purchase.count({ where }), await db.supplierPayment.count({ where })]).toEqual([0, 0, 0, 0]);
    expect(await db.payPayment.count({ where: { id: payPaymentId(ids.farm, month) } })).toBe(0);
    expect(await db.change.count({ where: { entityId: { in: tried } } })).toBe(0);
  });

  it("lets only who holds the accounts choose one (money.read)", async () => {
    const check = (ctx: TenantContext) => db.$transaction((tx) => checkTreasuryChoice(tx, ctx, ids.bankB, "bank"));
    expect(await check({ ...a, role: "worker" })).toEqual({ ok: false, error: "FORBIDDEN" });
    for (const role of ["owner", "manager", "accountant"] as const) expect(await check({ ...a, role })).toEqual({ ok: true, value: undefined });
  });

  it("moves a corrected sale's line to the account now chosen, keeps it when none is sent, and a cancel mirrors it", async () => {
    const s = sale({ paymentMethod: "transfer", treasuryId: ids.bankA });
    const saleId = idOf(s);
    const correct = (over: object) => m(S.correctSale, { saleId, pricePerKgCentimes: "1500", linePrices: [], vatCentimes: "0", ...over });
    expect(await statuses(a, s)).toEqual(["applied"]);
    await postPending(a);
    // only the account changes: the old line is reversed where it was, the new one posted on Banque B
    expect(await statuses(a, correct({ treasuryId: ids.bankB }))).toEqual(["applied"]);
    await postPending(a);
    const moved = [["5141", 20_000n, 0n, ids.bankA], ["5141", 0n, 20_000n, ids.bankA], ["5141", 20_000n, 0n, ids.bankB]];
    expect(await treasuryLines(saleId)).toEqual(moved);
    // a price correction from a phone that sends no account keeps the sale's
    expect(await statuses(a, correct({ pricePerKgCentimes: "1600" }))).toEqual(["applied"]);
    await postPending(a);
    expect((await db.sale.findUniqueOrThrow({ where: { id: saleId } })).treasuryId).toBe(ids.bankB);
    expect(await treasuryLines(saleId)).toEqual([...moved, ["5141", 0n, 20_000n, ids.bankB], ["5141", 20_000n, 0n, ids.bankB]]);
    // refused like a new one: the wrong kind, nothing changed
    expect(await statuses(a, correct({ treasuryId: ids.box2 }))).toEqual(["errors.TREASURY_ACCOUNT_MISMATCH"]);
    expect((await db.sale.findUniqueOrThrow({ where: { id: saleId } })).treasuryId).toBe(ids.bankB);

    expect(await statuses(a, m(S.cancelSale, { saleId }))).toEqual(["applied"]);
    await postPending(a);
    expect((await treasuryLines(saleId)).at(-1)).toEqual(["5141", 0n, 20_000n, ids.bankB]);
  });

  it("posts a purchase's paid part on the bank account chosen (a cheque too), the default without one; a cancel mirrors it", async () => {
    const transfer = purchase({ treasuryId: ids.bankB });
    const cheque = purchase({ paidMethod: "cheque", treasuryId: ids.bankB });
    const cash = purchase({ paidMethod: "cash", treasuryId: ids.box2 });
    const older = purchase();
    expect(await statuses(a, transfer, cheque, cash, older)).toEqual(Array(4).fill("applied"));
    await postPending(a);
    expect(await treasuryLines(idOf(transfer))).toEqual([["5141", 0n, 40_000n, ids.bankB]]);
    expect(await treasuryLines(idOf(cheque))).toEqual([["5141", 0n, 40_000n, ids.bankB]]);
    expect(await treasuryLines(idOf(cash))).toEqual([["5161", 0n, 40_000n, ids.box2]]);
    expect(await treasuryLines(idOf(older))).toEqual([["5141", 0n, 40_000n, ids.bankA]]);
    expect(await statuses(a, m(I.cancelPurchase, { purchaseId: idOf(transfer) }))).toEqual(["applied"]);
    await postPending(a);
    expect(await treasuryLines(idOf(transfer))).toEqual([["5141", 0n, 40_000n, ids.bankB], ["5141", 40_000n, 0n, ids.bankB]]);
  });

  it("posts a buyer's and a supplier's later payment on the account chosen, the default without one", async () => {
    const received = payment({ method: "transfer", treasuryId: ids.bankB });
    const receivedOld = payment();
    const paid = supplierPayment({ method: "transfer", treasuryId: ids.bankB });
    const paidOld = supplierPayment();
    expect(await statuses(a, received, receivedOld, paid, paidOld)).toEqual(Array(4).fill("applied"));
    await postPending(a);
    expect(await treasuryLines(idOf(received))).toEqual([["5141", 1_000n, 0n, ids.bankB]]);
    expect(await treasuryLines(idOf(receivedOld))).toEqual([["5161", 1_000n, 0n, ids.box1]]);
    expect(await treasuryLines(idOf(paid))).toEqual([["5141", 0n, 1_000n, ids.bankB]]);
    expect(await treasuryLines(idOf(paidOld))).toEqual([["5161", 0n, 1_000n, ids.box1]]);
  });

  it("pays wages from the account chosen, the default without one", async () => {
    expect(await statuses(a, wages(ids.farm, { treasuryId: ids.bankB }), wages(ids.farm2))).toEqual(["applied", "applied"]);
    await postPending(a);
    expect(await treasuryLines(payPaymentId(ids.farm, month))).toEqual([["5141", 0n, 15_000n, ids.bankB]]);
    expect(await treasuryLines(payPaymentId(ids.farm2, month))).toEqual([["5141", 0n, 15_000n, ids.bankA]]);
  });

  it("shows these lines in /treasury's balance of each account", async () => {
    const o = await treasuryOverview(a, month);
    if (!o.ok) throw new Error(o.error);
    const lines = await db.journalLine.groupBy({ by: ["treasuryId"], where: { organizationId: a.organizationId, account: { in: ["5141", "5161"] } }, _sum: { debitCentimes: true, creditCentimes: true } });
    const posted = new Map(lines.map((l) => [l.treasuryId, (l._sum.debitCentimes ?? 0n) - (l._sum.creditCentimes ?? 0n)]));
    expect(o.value.accounts.map((x) => [x.name, x.balanceCentimes])).toEqual(
      [["Banque A", ids.bankA], ["Banque B", ids.bankB], ["Caisse bureau", ids.box2], ["Caisse ferme", ids.box1]].map(([name, id]) => [name, posted.get(id) ?? 0n]),
    );
    // Banque B: the per-head sale 200,00, the corrected sale cancelled (0), the cheque purchase −400,00 (the transfer
    // one cancelled), the buyer's 10,00, the supplier's −10,00, the wages −150,00
    expect(o.value.accounts.find((x) => x.name === "Banque B")?.balanceCentimes).toBe(20_000n - 40_000n + 1_000n - 1_000n - 15_000n);
    expect(o.value.unassignedCentimes).toBe(0n);
  });
});
