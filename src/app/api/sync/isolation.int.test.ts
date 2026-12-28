import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { addFarmDays, farmDayOf } from "@/lib/kernel/farm-day";
import type { PushedMutation } from "@/lib/sync/protocol";
import { push } from "@/lib/sync/server";
import type { Role, TenantContext } from "@/lib/tenant";
import { planFor } from "@/modules/health/shared";
import { notify } from "@/modules/notifications";
import { attendanceId, taskAssignmentId, taskDoneId, taskKey } from "@/modules/workforce/shared";
import { twoTenants } from "@/test/tenant";
import { registry } from "./registry";

// SPEC X3, F3 and SPEC-m2-compliance CX2: no mutation accepts another organisation's record. Every registered mutation
// is pushed in organisation B's scope against organisation A's records, by the same user (a member of both, so only
// the organisation check stands in the way), just before A pushes it and sees it applied: the payload is valid and its
// target exists at that moment. A new mutation fails the guard until it is driven here or allowlisted with its reason.

/** Mutations whose payload names no record of an organisation: B's copy would be B's own record, not A's. */
const NO_TARGET: Record<string, string> = {
  "farm-registry.createFarm": "a top-level record, its parent is the caller's organisation",
  "inventory.createSupplier": "a top-level record",
  "sales.createBuyer": "a top-level record",
  "finance.createTreasuryAccount": "a top-level record",
  "reference-data.copyProtocol": "copies a shared catalogue template, which belongs to no organisation",
  "workforce.saveLabourRules": "the organisation's own rules, no record named",
  "climate.saveTargets": "the organisation's own targets, no record named",
  "market-prices.recordPrice": "a price seen at a market, no record named",
  "flock.recordBatchCost": "refused for everyone with USE_EXPENSES since SPEC-finance FN13, it writes nothing",
};

const m = (type: string, payload: unknown): PushedMutation => ({ id: uuidv7(), type, payload, createdAt: new Date().toISOString() });

describe("every sync mutation refuses another organisation's record (SPEC X3, CX2)", () => {
  let a: TenantContext;
  let bOrg: string;
  const as: Partial<Record<Role, TenantContext>> = {};
  const id = new Proxy({} as Record<string, string>, { get: (ids, key: string) => (ids[key] ??= uuidv7()) });

  beforeAll(async () => {
    await db.strain.createMany({ data: [{ id: "ross-308", name: "Ross 308" }, { id: "lohmann-brown", name: "Lohmann Brown", productionTypes: ["pullet", "layer"] }] });
    await db.product.createMany({
      data: [
        { id: "vaccine-gumboro", kind: "vaccine", nameFr: "Vaccin Gumboro", nameAr: "لقاح الجمبورو" },
        { id: "feed-starter", kind: "feed", nameFr: "Aliment démarrage", nameAr: "علف البداية" },
      ],
    });
    await db.eggGrade.create({ data: { id: "m", label: "M", sortOrder: 0 } });
    await db.protocolTemplate.create({ data: { id: "broiler-default", nameFr: "Modèle", nameAr: "نموذج", items: [{ dayOfAge: 14, productId: "vaccine-gumboro", method: "drinkingWater" }] } });
    const [ta, tb] = await twoTenants();
    a = as.owner = ta;
    bOrg = tb.organizationId;
    await db.membership.create({ data: { organizationId: bOrg, userId: a.userId, role: "owner" } });
    for (const [n, role] of (["manager", "worker"] as const).entries()) {
      const user = await db.user.create({ data: { phoneNumber: `+21260000001${n}`, name: role, email: `21260000001${n}@phone.invalid` } });
      await db.membership.createMany({ data: [{ organizationId: a.organizationId, userId: user.id, role }, { organizationId: bOrg, userId: user.id, role }] });
      as[role] = { userId: user.id, organizationId: a.organizationId, role };
    }
  }, 60_000);

  it("B is refused with NOT_FOUND and nothing written; A's same push then applies", { timeout: 240_000 }, async () => {
    const tried = new Set<string>();
    const problems: string[] = [];
    const written = () => Promise.all([db.change.count(), db.auditEvent.count(), db.notification.count()]);

    /** B first (the same user, in B's scope), then A. */
    const check = async (mutation: PushedMutation, by: Role = "owner", inB: object = {}) => {
      const actor = as[by]!;
      if (!(mutation.type in NO_TARGET)) {
        tried.add(mutation.type);
        const before = await written();
        const [b] = (await push({ ...actor, organizationId: bOrg }, [{ ...mutation, id: uuidv7(), payload: { ...(mutation.payload as object), ...inB } }], registry)).results;
        if (b?.status !== "rejected") problems.push(`${mutation.type}: B got ${b?.status ?? "no result"}`);
        else if (b.messageKey !== "errors.NOT_FOUND") problems.push(`${mutation.type}: B refused with ${b.messageKey}`);
        if (JSON.stringify(await written()) !== JSON.stringify(before)) problems.push(`${mutation.type}: B's refusal wrote rows`);
      }
      const [own] = (await push(actor, [mutation], registry)).results;
      if (own?.status !== "applied") problems.push(`${mutation.type}: A got ${own?.status === "rejected" ? own.messageKey : "no result"}`);
    };

    const today = farmDayOf(new Date());
    const ago = (n: number) => addFarmDays(today, -n);
    const placedOn = ago(40);
    const items = [{ dayOfAge: 14, productId: "vaccine-gumboro", method: "drinkingWater" as const }];
    const house = (houseId: string, name: string) => m("farm-registry.createHouse", { id: houseId, farmId: id.farm, name, areaM2: 1000, capacity: 10000, type: "closed" });
    const batch = (batchId: string, houseId: string, on: string, over: object = {}) => ({
      id: batchId, houseId, strainId: "ross-308", placedOn: on, chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "450", dayOldWeightGrams: null, ...over,
    });
    const place = (batchId: string, houseId: string, on: string, over: object = {}) => m("flock.placeBatch", batch(batchId, houseId, on, over));
    const lot = (itemId: string, kind: string, productId: string | null, unit: string) =>
      m("inventory.createStockItem", { id: itemId, farmId: id.farm, productId, kind, name: kind, unit, lot: "L1", expiresOn: "2027-06-30" });
    const purchase = (itemId: string, quantity: number, unitPriceCentimes: string, purchaseId = uuidv7()) =>
      m("inventory.recordPurchase", { id: purchaseId, movementId: uuidv7(), supplierId: id.supplier, stockItemId: itemId, day: ago(41), quantity, unitPriceCentimes, paidCentimes: "0", dueOn: null });
    const sale = (saleId: string, over: object = {}) =>
      m("sales.recordSale", { id: saleId, batchId: id.batch, buyerId: id.buyer, day: ago(2), birds: 50, farmWeightGrams: 100_000, buyerWeightGrams: null, pricePerKgCentimes: "1450", paymentMethod: "credit", paidCentimes: "0", instrument: null, ...over });
    const employee = (employeeId: string, phone: string | null) =>
      m("workforce.createEmployee", { id: employeeId, farmId: id.farm, name: "E", job: "worker", phone, housedOnFarm: true, startedOn: "2026-01-01", leftOn: null, dailyWageCentimes: "15000", cnssNumber: "123456789", houseIds: [] });
    const routineKey = taskKey.routine(id.routine);
    const oneOffKey = taskKey.oneoff(id.task);
    const plan = (planId: string, houseId: string, placeOn: string) =>
      m("planning.savePlan", { id: planId, houseId, placeOn, chicks: 1000, strainId: "ross-308", hatchery: "Couvoir X", chickPriceCentimes: "450", saleAge: 35 });
    const counts = (normal: number) => ({ normal, cracked: 0, dirty: 0, doubleYolk: 0, floor: 0, broken: 0 });
    const expense = (expenseId: string, amountCentimes: string) =>
      m("finance.recordExpense", { id: expenseId, day: ago(3), category: "electricity", amountCentimes, paidFrom: "credit", treasuryId: null, note: null, batchId: id.batch, serviceMonth: null });

    // The rest of the payload as A sends it; `inB`: what a phone in B's scope derives differently (an id from the organisation).
    const steps: [PushedMutation, Role?, object?][] = [
      // farm-registry, reference-data
      [m("farm-registry.createFarm", { id: id.farm, name: "El Kheir", region: "R", province: "P", commune: "C", gps: null, onssa: null })],
      [m("farm-registry.updateFarm", { id: id.farm, changes: { name: "El Kheir 2" } })],
      ...[id.house, id.house2, id.house3, id.house4, id.rearing, id.laying].map((h, i): [PushedMutation] => [house(h, `Bâtiment ${i + 1}`)]),
      [m("farm-registry.updateHouse", { id: id.house, changes: { name: "Bâtiment A" } })],
      [m("reference-data.copyProtocol", { id: id.protocol, templateId: "broiler-default", name: "Mon programme" })],
      [m("reference-data.updateProtocol", { id: id.protocol, changes: { name: "Programme 2" } })],
      // inventory
      [m("inventory.createSupplier", { id: id.supplier, name: "Alf", phone: null })],
      [lot(id.feed, "feed", "feed-starter", "kg")], [lot(id.gumboro, "vaccine", "vaccine-gumboro", "dose")], [lot(id.medicine, "medicine", null, "ml")],
      [purchase(id.feed, 1_000_000, "450")], [purchase(id.gumboro, 5000, "20")], [purchase(id.medicine, 2000, "10")],
      [purchase(id.feed, 10_000, "450", id.cancelledPurchase)], [m("inventory.cancelPurchase", { purchaseId: id.cancelledPurchase })],
      [m("inventory.adjustStock", { id: uuidv7(), stockItemId: id.feed, day: ago(1), quantity: -1000, reason: "Sac percé" })],
      [m("inventory.setThreshold", { stockItemId: id.feed, lowStockThreshold: 50_000 })],
      [m("inventory.recordSupplierPayment", { id: id.supplierCheque, supplierId: id.supplier, day: ago(3), amountCentimes: "100000", method: "cheque", instrument: { number: "CHQ-9", dueOn: ago(1) } })],
      [m("inventory.debitIssued", { id: uuidv7(), instrumentId: id.supplierCheque, day: ago(1) })],
      // flock: an open broiler batch, one closed, reopened and closed again, pullets moved to lay
      [place(id.batch, id.house, placedOn)],
      [m("flock.correctPlacement", { batchId: id.batch, changes: { hatchery: "Couvoir Y" } })],
      [m("flock.recordDay", { batchId: id.batch, day: ago(39), changes: { dead: 2, culled: 0, feed: { stockItemId: id.feed, grams: 100_000 } } })],
      [m("flock.recordWeighing", { id: uuidv7(), batchId: id.batch, day: ago(33), sample: { totalGrams: 9_600, count: 50 } })],
      [place(id.closed, id.house2, ago(60))],
      [m("flock.closeBatch", { batchId: id.closed, day: ago(6), reason: "Fin de lot" })],
      [m("flock.reopenBatch", { batchId: id.closed, reason: "Fermé par erreur" })],
      [m("flock.closeBatch", { batchId: id.closed, day: ago(5), reason: "Fin de lot" })],
      [place(id.layers, id.house3, ago(10), { species: "layer", strainId: "lohmann-brown", ageAtPlacementDays: 200 })],
      [place(id.pullets, id.rearing, ago(130), { species: "pullet", strainId: "lohmann-brown" })],
      [m("flock.transferToLaying", { batchId: id.pullets, day: ago(1), newBatchId: id.hens, houseId: id.laying, hens: 900 })],
      // health
      [m("health.planVaccinations", { batchId: id.batch, protocolId: id.protocol, items })],
      [m("health.recordVaccination", { id: planFor(id.batch, placedOn, items)[0].id, on: addFarmDays(placedOn, 14), stockItemId: id.gumboro, doses: 990, method: "drinkingWater" })],
      [m("health.addVaccination", { id: id.vaccination, batchId: id.batch, dayOfAge: 45, productId: "vaccine-gumboro", method: "drinkingWater" })],
      [m("health.moveVaccination", { id: id.vaccination, dayOfAge: 46 })],
      [m("health.cancelVaccination", { id: id.vaccination })],
      [m("health.recordTreatment", { id: uuidv7(), batchId: id.batch, stockItemId: id.medicine, quantity: 500, dose: "1 ml par litre", startOn: ago(20), endOn: ago(17), reason: "Toux", prescriber: "Dr Alaoui", withdrawalDays: 5 })],
      [m("health.recordVetVisit", { id: uuidv7(), batchId: id.batch, on: ago(20), vetName: "Dr Alaoui", notes: "Toux" })],
      // eggs
      [m("eggs.recordCollection", { id: id.collection, batchId: id.layers, day: ago(2), counts: counts(600), sample: null })],
      [m("eggs.correctCollection", { id: id.collection, counts: counts(610), sample: null })],
      [m("eggs.gradeEggs", { id: uuidv7(), batchId: id.layers, laidOn: ago(2), grades: { m: 100 } })],
      [m("eggs.discardEggs", { id: uuidv7(), batchId: id.layers, laidOn: ago(2), item: "grade:m", eggs: 10, reason: "Cassés" })],
      // sales
      [m("sales.createBuyer", { id: id.buyer, name: "Abattoir Atlas", phone: null, type: "abattoir" })],
      [m("sales.setBuyerAddress", { buyerId: id.buyer, address: "12 route de Casablanca, Settat" })],
      [m("sales.setCreditLimit", { buyerId: id.buyer, limitCentimes: "1000000" })],
      [m("sales.unblockBuyer", { buyerId: id.buyer })],
      [sale(id.sale)],
      [sale(id.chequeSale, { paymentMethod: "cheque", paidCentimes: "145000", instrument: { number: "CHQ-1", dueOn: ago(1) } })],
      [m("sales.setInstrumentState", { id: uuidv7(), instrumentId: id.chequeSale, state: "remitted", day: ago(1) })],
      [m("sales.recordPayment", { id: uuidv7(), buyerId: id.buyer, day: ago(1), amountCentimes: "10000", method: "cash" })],
      [sale(id.cancelledSale)], [m("sales.cancelSale", { saleId: id.cancelledSale })],
      [sale(id.correctedSale)], [m("sales.correctSale", { saleId: id.correctedSale, pricePerKgCentimes: "1500", linePrices: [], vatCentimes: "0" })],
      [m("sales.recordConsumption", { id: uuidv7(), batchId: id.batch, day: ago(1), takenBy: "employee", kind: "live", birds: 5, farmWeightGrams: 10_000 })],
      [m("sales.recordEggSale", { id: uuidv7(), batchId: id.layers, buyerId: id.buyer, day: ago(1), lines: [{ item: "ungraded", eggs: 300, unitPriceCentimes: "3300" }], paymentMethod: "cash", paidCentimes: "33000", instrument: null })],
      [m("sales.recordHeadSale", { id: uuidv7(), batchId: id.hens, buyerId: id.buyer, day: ago(1), lines: [{ item: "hen", birds: 10, pricePerHeadCentimes: "5000" }], farmWeightGrams: null, paymentMethod: "cash", paidCentimes: "50000", instrument: null })],
      // A manager's credit sale past the limit waits for the owner, who approves it.
      [sale(id.heldSale, { birds: 500, farmWeightGrams: 1_000_000, pricePerKgCentimes: "1500" }), "manager"],
      [m("sales.approveCredit", { saleId: id.heldSale })],
      // finance: the expenses name the batch, so that it is the record another organisation would reach
      [m("finance.createTreasuryAccount", { id: id.cash, kind: "cash", name: "Caisse" })],
      [m("finance.createTreasuryAccount", { id: id.bank, kind: "bank", name: "Banque" })],
      [m("finance.recordTransfer", { id: uuidv7(), day: ago(3), amountCentimes: "10000", fromId: id.bank, toId: id.cash })],
      [expense(id.expense, "390000")], [expense(id.cancelledExpense, "390000")],
      [m("finance.correctExpense", { ...(expense(id.expense, "380000").payload as object) })],
      [m("finance.cancelExpense", { expenseId: id.cancelledExpense })],
      // workforce: Said is the worker's employee record (linked by phone), Hamid is someone else
      [employee(id.said, "0600000011")], [employee(id.hamid, null)],
      [m("workforce.updateEmployee", { id: id.hamid, changes: { name: "Hamid" } })],
      [m("workforce.setAttendance", { id: attendanceId(id.hamid, "2026-09-01"), employeeId: id.hamid, day: "2026-09-01", status: "present", arrivedAt: null })],
      [m("workforce.checkIn", { id: attendanceId(id.said, today), employeeId: id.said, day: today, time: "07:00" }), "worker"],
      [m("workforce.recordAdvance", { id: uuidv7(), employeeId: id.said, day: "2026-09-02", amountCentimes: "5000", deductMonth: "2026-09", note: null })],
      [m("workforce.saveLabourRules", { id: uuidv7(), validFrom: "2026-01-01", source: "Test, not a real circular", smagDailyCentimes: "10000", employeeCappedBp: 400, employeeUncappedBp: 200, employerCappedBp: 800, employerUncappedBp: 1000, monthlyCapCentimes: "300000" })],
      [m("workforce.validatePay", { farmId: id.farm, month: "2026-09" })],
      [m("workforce.payWages", { farmId: id.farm, month: "2026-09", day: "2026-09-30", paidFrom: "bank" })],
      [m("workforce.addStaffRecord", { id: uuidv7(), employeeId: id.said, day: "2026-11-04", kind: "training", topic: "biosecurity", note: null })],
      [m("workforce.saveRoutine", { id: id.routine, farmId: id.farm, houseId: null, employeeId: null, title: "Abreuvoirs", time: null, everyDays: 1, startOn: "2026-01-01", fromAge: null, stopOn: null })],
      [m("workforce.addTask", { id: id.task, farmId: id.farm, houseId: null, employeeId: null, day: today, title: "Camion", time: null })],
      [m("workforce.tickTask", { id: taskDoneId(oneOffKey, today), farmId: id.farm, key: oneOffKey, day: today })],
      [m("workforce.untickTask", { id: taskDoneId(oneOffKey, today) })],
      [m("workforce.cancelTask", { id: id.task })],
      [m("workforce.assignTask", { id: taskAssignmentId(a.organizationId, routineKey, today), farmId: id.farm, key: routineKey, day: today, employeeId: id.hamid }), "owner", { id: taskAssignmentId(bOrg, routineKey, today) }],
      // climate, market prices, planning
      [m("climate.saveTargets", { id: uuidv7(), validFrom: "2026-01-01", source: "Test", bands: [{ fromAge: 30, toAge: 45, temperatureMinTenths: 100, temperatureMaxTenths: 200, humidityMin: null, humidityMax: null, ammoniaMax: null }] })],
      [m("climate.recordReading", { id: uuidv7(), houseId: id.house, day: today, time: "06:00", temperatureTenths: 245, humidity: 68, ammonia: null })],
      [m("climate.startPowerCut", { id: id.cut, farmId: id.farm, startedAt: new Date(Date.now() - 3_600_000).toISOString() })],
      [m("climate.endPowerCut", { id: id.cut, endedAt: new Date().toISOString(), generatorStarted: true, generatorSeconds: 40, dieselMl: 18_000 })],
      [m("market-prices.recordPrice", { id: uuidv7(), product: "liveBroiler", day: ago(1), priceCentimes: "1400", seenOn: "Souk" })],
      [plan(id.plan, id.house4, today)],
      [m("planning.placeFromPlan", { planId: id.plan, batch: batch(id.planned, id.house4, today) })],
      [plan(id.cancelledPlan, id.house, addFarmDays(today, 60))],
      [m("planning.cancelPlan", { id: id.cancelledPlan })],
      [m("planning.saveDowntime", { id: uuidv7(), farmId: id.farm, validFrom: "2026-01-01", minDays: 28, source: "Test" })],
      // biosecurity, documents
      [m("biosecurity.recordVisit", { id: id.visit, farmId: id.farm, enteredAt: new Date().toISOString(), visitor: "Livreur", vehicle: null, purpose: "gas", recentFarm: false, wheelsDisinfected: true, footbath: true, farmClothing: false, zone: "clean" })],
      [m("biosecurity.editVisit", { id: id.visit, changes: { visitor: "Livreur de gaz" } })],
      [m("biosecurity.recordDisposal", { id: id.disposal, farmId: id.farm, day: ago(39), batchId: id.batch, birds: 2, weightGrams: 100, method: "incineration", methodNote: null })],
      [m("biosecurity.editDisposal", { id: id.disposal, changes: { weightGrams: 120 } })],
      [m("biosecurity.recordManure", { id: id.manure, farmId: id.farm, day: ago(4), houseId: id.house2, batchId: id.closed, quantityKg: 18000, destination: "stored", recipient: null })],
      [m("biosecurity.editManure", { id: id.manure, changes: { quantityKg: 17000 } })],
      [m("biosecurity.recordRodentCheck", { id: id.rodent, farmId: id.farm, houseId: id.house, day: ago(2), action: "baitPlaced", product: null })],
      [m("biosecurity.editRodentCheck", { id: id.rodent, changes: { product: "Raticide" } })],
      [m("biosecurity.startCleanout", { id: id.cleanout, houseId: id.house2, afterBatchId: id.closed, startedOn: ago(4) })],
      [m("biosecurity.recordCleanoutStep", { id: id.step, cleanoutId: id.cleanout, step: "manureOut", day: ago(3), product: null, dose: null, productLot: null, note: null })],
      [m("biosecurity.editCleanoutStep", { id: id.step, changes: { note: "Fumier sorti" } })],
      [m("documents.createDocument", { id: id.document, title: "Assurance", category: "insurance", farmId: id.farm, issuedOn: null, expiresOn: "2027-11-30", notes: null })],
      [m("documents.updateDocument", { id: id.document, changes: { title: "Assurance 2027" } })],
    ];
    for (const [mutation, by, inB] of steps) await check(mutation, by, inB);

    // notifications: the owner's own notice, marked read from B's scope by the same user.
    await db.$transaction((tx) => notify(tx, a, { userIds: [a.userId], templateKey: "test", params: {}, urgency: "normal" }));
    const notice = await db.notification.findFirstOrThrow({ where: { userId: a.userId, organizationId: a.organizationId } });
    await check(m("notifications.markRead", { id: notice.id }));

    expect(problems).toEqual([]);
    // The guard: every registered mutation is driven against another organisation's record, or allowlisted.
    expect([...tried].filter((t) => t in NO_TARGET)).toEqual([]);
    expect([...tried, ...Object.keys(NO_TARGET)].sort()).toEqual(Object.keys(registry.mutations).sort());
  });
});
