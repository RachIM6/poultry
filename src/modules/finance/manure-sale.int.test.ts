import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { addFarmDays, farmDayOf } from "@/lib/kernel/farm-day";
import type { PushedMutation } from "@/lib/sync/protocol";
import { pull, push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { BIOSECURITY_MUTATIONS as B } from "@/modules/biosecurity/schema";
import { listLegalEntities } from "@/modules/farm-registry";
import { postPending, setPeriodLocked, treasuryOverview } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { twoTenants } from "@/test/tenant";

// SPEC-m2-compliance BS7, SPEC-finance §9 "Manure sold (T135)": a removal `sold` carries the money received at once
// (cash or transfer), typed by an owner or a manager only; finance posts D 5161 / 5141 (the account chosen, T132) / C
// 71213, and reverses and reposts a later version (FN7).
const m = (type: string, payload: unknown): PushedMutation => ({ id: uuidv7(), type, payload, createdAt: "2026-12-28T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: PushedMutation[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const today = farmDayOf(new Date());
const day = addFarmDays(today, -2);
const idOf = (x: PushedMutation) => (x.payload as { id: string }).id;

/** Every line of the removal's entries and their reversals, oldest first: [journal, account, debit, credit, treasury account]. */
const posted = async (sourceId: string) => {
  const ids = (await db.journalEntry.findMany({ where: { sourceId }, select: { id: true } })).map((e) => e.id);
  const entries = await db.journalEntry.findMany({
    where: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { lines: { orderBy: { debitCentimes: "desc" } } },
  });
  return entries.flatMap((e) => e.lines.map((l) => [e.journal, l.account, l.debitCentimes, l.creditCentimes, l.treasuryId]));
};

describe("manure sold: its money recorded and posted (SPEC-m2-compliance BS7, SPEC-finance §9 T135)", () => {
  let a: TenantContext, b: TenantContext;
  const ids = { farm: uuidv7(), house: uuidv7(), box1: uuidv7(), box2: uuidv7(), bankA: uuidv7(), bankB: uuidv7(), theirBank: uuidv7() };
  const removal = (over: object = {}) => ({ id: uuidv7(), farmId: ids.farm, day, houseId: ids.house, batchId: null, quantityKg: 5000, destination: "sold", recipient: "Ferme Ouled Said", spreadDeclared: false, ...over });
  const record = (over: object = {}) => m(B.recordManure, removal(over));
  const edit = (id: string, changes: object) => m(B.editManure, { id, changes });
  const worker = () => ({ ...a, role: "worker" as const });
  const money = { amountCentimes: "150000", paymentMethod: "transfer", treasuryId: ids.bankB };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [a, b] = await twoTenants();
    const setup = [
      m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
      m("farm-registry.createHouse", { id: ids.house, farmId: ids.farm, name: "B1", areaM2: 1000, capacity: 10000, type: "closed" }),
      // two of each kind: box1 and bankA, created first, are the defaults
      m("finance.createTreasuryAccount", { id: ids.box1, kind: "cash", name: "Caisse ferme" }),
      m("finance.createTreasuryAccount", { id: ids.bankA, kind: "bank", name: "Banque A" }),
      m("finance.createTreasuryAccount", { id: ids.box2, kind: "cash", name: "Caisse bureau" }),
      m("finance.createTreasuryAccount", { id: ids.bankB, kind: "bank", name: "Banque B" }),
    ];
    expect(await statuses(a, ...setup)).toEqual(Array(setup.length).fill("applied"));
    expect(await statuses(b, m("finance.createTreasuryAccount", { id: ids.theirBank, kind: "bank", name: "Leur banque" }))).toEqual(["applied"]);
  });

  it("an owner's sale posts on the account chosen (D 5141 or 5161 / C 71213), the default without one, once", async () => {
    const transfer = record(money);
    const cash = record({ amountCentimes: "20050", paymentMethod: "cash" }); // an older form's way: no account, the default
    const manager = record({ amountCentimes: "10000", paymentMethod: "cash", treasuryId: ids.box2 });
    expect(await statuses(a, transfer, cash)).toEqual(["applied", "applied"]);
    expect(await statuses({ ...a, role: "manager" }, manager)).toEqual(["applied"]);
    expect(await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(transfer) } })).toMatchObject({ amountCentimes: 150_000n, paymentMethod: "transfer", treasuryId: ids.bankB });
    await postPending(a);
    await postPending(a); // a replay posts nothing more
    expect(await posted(idOf(transfer))).toEqual([["BQ", "5141", 150_000n, 0n, ids.bankB], ["BQ", "71213", 0n, 150_000n, null]]);
    expect(await posted(idOf(cash))).toEqual([["CA", "5161", 20_050n, 0n, ids.box1], ["CA", "71213", 0n, 20_050n, null]]);
    expect(await posted(idOf(manager))).toEqual([["CA", "5161", 10_000n, 0n, ids.box2], ["CA", "71213", 0n, 10_000n, null]]);
    const o = await treasuryOverview(a, day.slice(0, 7));
    if (!o.ok) throw new Error(o.error);
    expect(o.value.accounts.find((x) => x.name === "Banque B")?.balanceCentimes).toBe(150_000n);
  });

  it("refuses a worker's money, the wrong account, another organisation's, an amount without its method; nothing kept", async () => {
    const refused = [
      [worker(), record({ amountCentimes: "1000", paymentMethod: "cash" }), "errors.FORBIDDEN"],
      [worker(), record({ amountCentimes: null }), "errors.FORBIDDEN"], // not even an empty one
      [a, record({ ...money, treasuryId: ids.box2 }), "errors.TREASURY_ACCOUNT_MISMATCH"],
      [a, record({ ...money, treasuryId: ids.theirBank }), "errors.NOT_FOUND"],
      [a, record({ amountCentimes: "1000" }), "errors.INVALID_INPUT"],
      [a, record({ amountCentimes: "0", paymentMethod: "cash" }), "errors.INVALID_INPUT"],
      [a, record({ amountCentimes: "1000", paymentMethod: "cheque" }), "errors.INVALID_INPUT"], // received at once only
    ] as const;
    for (const [ctx, x, error] of refused) expect(await statuses(ctx, x)).toEqual([error]);
    expect(await db.manureRemoval.count({ where: { id: { in: refused.map(([, x]) => idOf(x)) } } })).toBe(0);
  });

  it("a worker's sale has no amount and posts nothing; the owner adds it and it posts once; the worker's pull has no money", async () => {
    const sold = record();
    expect(await statuses(worker(), sold)).toEqual(["applied"]);
    await postPending(a);
    expect(await posted(idOf(sold))).toEqual([]);
    // a worker can't add it, even as a correction
    expect(await statuses(worker(), edit(idOf(sold), { amountCentimes: "90000", paymentMethod: "cash" }))).toEqual(["errors.FORBIDDEN"]);
    const added = edit(idOf(sold), { amountCentimes: "90000", paymentMethod: "cash", treasuryId: null });
    expect(await statuses(a, added, added)).toEqual(["applied", "applied"]);
    await postPending(a);
    expect(await posted(idOf(sold))).toEqual([["CA", "5161", 90_000n, 0n, ids.box1], ["CA", "71213", 0n, 90_000n, null]]);
    // the worker corrects the quantity: the money stays, the entry too
    expect(await statuses(worker(), edit(idOf(sold), { quantityKg: 5200 }))).toEqual(["applied"]);
    await postPending(a);
    expect((await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(sold) } })).amountCentimes).toBe(90_000n);
    expect(await posted(idOf(sold))).toHaveLength(2);

    const pulled = (await pull(worker(), 0, registry)).changes.filter((c) => c.entity === "manureRemoval");
    expect(pulled.length).toBeGreaterThan(0);
    for (const c of pulled) for (const k of ["amountCentimes", "paymentMethod", "treasuryId"]) expect(c.data, k).not.toHaveProperty(k);
    const owners = (await pull(a, 0, registry)).changes.filter((c) => c.entity === "manureRemoval" && c.id === idOf(sold));
    expect(owners.at(-1)?.data).toMatchObject({ quantityKg: 5200, amountCentimes: "90000", paymentMethod: "cash", treasuryId: null });
  });

  it("a corrected amount or account reverses and reposts; changed from sold, the entry is reversed and the money gone", async () => {
    const sold = record(money);
    expect(await statuses(a, sold)).toEqual(["applied"]);
    await postPending(a);
    expect(await statuses(a, edit(idOf(sold), { amountCentimes: "160000" }))).toEqual(["applied"]);
    await postPending(a);
    const corrected = [
      ["BQ", "5141", 150_000n, 0n, ids.bankB], ["BQ", "71213", 0n, 150_000n, null],
      ["BQ", "71213", 150_000n, 0n, null], ["BQ", "5141", 0n, 150_000n, ids.bankB], // the reversal
      ["BQ", "5141", 160_000n, 0n, ids.bankB], ["BQ", "71213", 0n, 160_000n, null],
    ];
    expect(await posted(idOf(sold))).toEqual(corrected);
    // the account alone, checked as a new one: refused when of the wrong kind, moved when right
    expect(await statuses(a, edit(idOf(sold), { treasuryId: ids.box2 }))).toEqual(["errors.TREASURY_ACCOUNT_MISMATCH"]);
    expect(await statuses(a, edit(idOf(sold), { treasuryId: ids.bankA }))).toEqual(["applied"]);
    await postPending(a);
    expect((await posted(idOf(sold))).slice(6).map((l) => l[4])).toEqual([null, ids.bankB, ids.bankA, null]);

    // changed from sold (by an owner or a manager: a worker is refused, see below), the money goes, its entry is reversed
    expect(await statuses(a, edit(idOf(sold), { destination: "given" }))).toEqual(["applied"]);
    await postPending(a);
    expect(await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(sold) } })).toMatchObject({ destination: "given", amountCentimes: null, paymentMethod: null, treasuryId: null });
    const lines = await posted(idOf(sold));
    expect(lines.slice(-2)).toEqual([["BQ", "71213", 160_000n, 0n, null], ["BQ", "5141", 0n, 160_000n, ids.bankA]]);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: idOf(sold), action: "update" }, orderBy: { id: "desc" } }); // uuidv7: newest last
    expect(audit.after).toMatchObject({ destination: "given", amountCentimes: null, paymentMethod: null, treasuryId: null });
  });

  it("a worker can't move the books: no new destination nor day on a priced sale; the compliance fields stay correctable", async () => {
    const sold = record(money);
    expect(await statuses(a, sold)).toEqual(["applied"]);
    await postPending(a);
    const before = await posted(idOf(sold));
    expect(await statuses(worker(), edit(idOf(sold), { destination: "given" }), edit(idOf(sold), { day: addFarmDays(today, -3) }))).toEqual(["errors.FORBIDDEN", "errors.FORBIDDEN"]);
    expect(await statuses(worker(), edit(idOf(sold), { quantityKg: 4800, recipient: "Ferme Ait Ali" }))).toEqual(["applied"]);
    await postPending(a);
    expect(await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(sold) } })).toMatchObject({ destination: "sold", day: new Date(`${day}T00:00:00Z`), quantityKg: 4800, amountCentimes: 150_000n });
    expect(await posted(idOf(sold))).toEqual(before);
    // the same day, sent again, moves nothing: allowed; a removal with no amount: free to correct
    expect(await statuses(worker(), edit(idOf(sold), { day, destination: "sold" }))).toEqual(["applied"]);
    const unpriced = record();
    expect(await statuses(worker(), unpriced, edit(idOf(unpriced), { destination: "given", day: addFarmDays(today, -3) }))).toEqual(["applied", "applied"]);
  });

  it("re-checks the account when only the payment method changes: a cash box never carries a transfer", async () => {
    const sold = record({ amountCentimes: "30000", paymentMethod: "cash", treasuryId: ids.box2 });
    expect(await statuses(a, sold)).toEqual(["applied"]);
    expect(await statuses(a, edit(idOf(sold), { paymentMethod: "transfer" }))).toEqual(["errors.TREASURY_ACCOUNT_MISMATCH"]);
    expect(await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(sold) } })).toMatchObject({ paymentMethod: "cash", treasuryId: ids.box2 });
    expect(await statuses(a, edit(idOf(sold), { paymentMethod: "transfer", treasuryId: null }))).toEqual(["applied"]);
    await postPending(a);
    expect((await posted(idOf(sold))).slice(-2)).toEqual([["BQ", "5141", 30_000n, 0n, ids.bankA], ["BQ", "71213", 0n, 30_000n, null]]);
  });

  it("refuses a day in the future, on record and on correction", async () => {
    const tomorrow = addFarmDays(today, 2);
    const sold = record(money);
    expect(await statuses(a, record({ day: tomorrow }), sold, edit(idOf(sold), { day: tomorrow }))).toEqual(["errors.DAY_IN_FUTURE", "applied", "errors.DAY_IN_FUTURE"]);
  });

  it("a correction of a locked month posts in the first open month", async () => {
    const [entity] = await listLegalEntities(a);
    const old = addFarmDays(today, -62);
    const sold = record({ ...money, day: old });
    expect(await statuses(a, sold)).toEqual(["applied"]);
    await postPending(a);
    expect((await setPeriodLocked(a, entity.id, old.slice(0, 7), true)).ok).toBe(true);
    expect(await statuses(a, edit(idOf(sold), { amountCentimes: "140000" }))).toEqual(["applied"]);
    await postPending(a);
    const [first, ...later] = await db.journalEntry.findMany({ where: { sourceId: idOf(sold) }, orderBy: { createdAt: "asc" } });
    const reversal = await db.journalEntry.findFirstOrThrow({ where: { reversesId: first.id } });
    expect([first, reversal, ...later].map((e) => e.day.toISOString().slice(0, 7) > old.slice(0, 7))).toEqual([false, true, true]);
    expect((await setPeriodLocked(a, entity.id, old.slice(0, 7), false)).ok).toBe(true);
  });

  it("keeps organisations apart", async () => {
    const ours = record(money);
    expect(await statuses(a, ours)).toEqual(["applied"]);
    expect(await statuses(b, edit(idOf(ours), { amountCentimes: "1" }), record())).toEqual(["errors.NOT_FOUND", "errors.NOT_FOUND"]);
    expect(await statuses(b, edit(idOf(ours), { amountCentimes: "1", paymentMethod: "transfer", treasuryId: ids.theirBank }))).toEqual(["errors.NOT_FOUND"]);
    expect((await db.manureRemoval.findUniqueOrThrow({ where: { id: idOf(ours) } })).amountCentimes).toBe(150_000n);
    expect((await pull(b, 0, registry)).changes.filter((c) => c.entity === "manureRemoval")).toEqual([]);
  });
});
