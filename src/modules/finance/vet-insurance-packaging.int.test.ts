import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, postEntry, postPending, reverseEntry } from "@/modules/finance";
import { AccountsFile, FINANCE_MUTATIONS as F } from "@/modules/finance/schema";
import { twoTenants } from "@/test/tenant";

// SPEC-finance §9 T128 (FQ24, FQ26, FQ29, the accountant's opinion of 2026-12-16): vet fees, insurance by its contract,
// packaging by its use and vaccines with the PCA off, posted on the accounts she ruled, with and without the PCA.
const m = (type: string, payload: unknown) => ({ id: uuidv7(), type, payload, createdAt: "2026-03-10T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: ReturnType<typeof m>[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey.replace("errors.", "") : r.status));
const linesOf = async (sourceModule: string, sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceModule, sourceId } }, orderBy: [{ debitCentimes: "desc" }, { account: "asc" }] })).map((l) => [l.account, l.debitCentimes, l.creditCentimes]);

describe("vet fees, insurance, packaging and vaccines on their accounts (T128)", () => {
  let withPca: TenantContext, noPca: TenantContext;
  const setUp = (ctx: TenantContext, ids: Record<string, string>) =>
    statuses(
      ctx,
      m(F.createTreasuryAccount, { id: ids.box, kind: "cash", name: "Caisse" }),
      m("farm-registry.createFarm", { id: ids.farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
      m("inventory.createSupplier", { id: ids.supplier, name: "Emballages du Souss", phone: null }),
      m("inventory.createStockItem", { id: ids.trays, farmId: ids.farm, productId: null, kind: "packaging_lost", name: "Alvéoles 30 œufs", unit: "unit", lot: null, expiresOn: null }),
      m("inventory.createStockItem", { id: ids.crates, farmId: ids.farm, productId: null, kind: "packaging_returnable", name: "Caisses consignées", unit: "unit", lot: null, expiresOn: null }),
      m("inventory.createStockItem", { id: ids.vaccine, farmId: ids.farm, productId: null, kind: "vaccine", name: "HB1", unit: "dose", lot: "L7", expiresOn: "2027-06-30" }),
      m("inventory.createStockItem", { id: ids.disinfectant, farmId: ids.farm, productId: null, kind: "disinfectant", name: "Désinfectant", unit: "unit", lot: null, expiresOn: null }),
    );
  const purchase = (stockItemId: string, supplierId: string, quantity: number, unitPriceCentimes: string) =>
    m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId, stockItemId, day: "2026-03-02", quantity, unitPriceCentimes, paidCentimes: "0", dueOn: null });
  const expense = (box: string, category: string, amountCentimes: string) => ({ id: uuidv7(), day: "2026-03-03", category, amountCentimes, vatCentimes: "0", paidFrom: "cash", treasuryId: box, note: null, batchId: null, serviceMonth: null });
  const a = { box: uuidv7(), farm: uuidv7(), supplier: uuidv7(), trays: uuidv7(), crates: uuidv7(), vaccine: uuidv7(), disinfectant: uuidv7() };
  const b = { box: uuidv7(), farm: uuidv7(), supplier: uuidv7(), trays: uuidv7(), crates: uuidv7(), vaccine: uuidv7(), disinfectant: uuidv7() };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [withPca, noPca] = await twoTenants();
    expect(await changeAccountingChoices(withPca, (await listLegalEntities(withPca))[0].id, { books: "ledger", pcaOverlay: true, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(await changeAccountingChoices(noPca, (await listLegalEntities(noPca))[0].id, { books: "ledger", pcaOverlay: false, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(await setUp(withPca, a)).toEqual(Array(7).fill("applied"));
    expect(await setUp(noPca, b)).toEqual(Array(7).fill("applied"));
  });

  it("posts a packaging purchase by its use, 61231 lost or 61232 recoverable non identifiable, in both charts (FQ26)", async () => {
    for (const [ctx, ids] of [[withPca, a], [noPca, b]] as const) {
      const lost = purchase(ids.trays, ids.supplier, 2_000, "150"); // 2 000 trays at 1,50
      const returnable = purchase(ids.crates, ids.supplier, 100, "2500"); // 100 crates at 25,00
      expect(await statuses(ctx, lost, returnable)).toEqual(["applied", "applied"]);
      await postPending(ctx);
      expect(await linesOf("inventory", (lost.payload as { id: string }).id)).toEqual([["61231", 300_000n, 0n], ["4411", 0n, 300_000n]]);
      expect(await linesOf("inventory", (returnable.payload as { id: string }).id)).toEqual([["61232", 250_000n, 0n], ["4411", 0n, 250_000n]]);
    }
  });

  it("posts a vaccine purchase on 6121 with the PCA off, like the feed, and on 612123 with it (FQ29)", async () => {
    const off = purchase(b.vaccine, b.supplier, 1_000, "240"); // 1 000 doses at 2,40
    const on = purchase(a.vaccine, a.supplier, 1_000, "240");
    expect(await statuses(noPca, off)).toEqual(["applied"]);
    expect(await statuses(withPca, on)).toEqual(["applied"]);
    await postPending(noPca);
    await postPending(withPca);
    expect(await linesOf("inventory", (off.payload as { id: string }).id)).toEqual([["6121", 240_000n, 0n], ["4411", 0n, 240_000n]]);
    expect(await linesOf("inventory", (on.payload as { id: string }).id)).toEqual([["612123", 240_000n, 0n], ["4411", 0n, 240_000n]]);
  });

  // T143: FN6's « Vaccine / medicine / disinfectant purchase | 612123 », its own kind, no lot needed
  it("posts a disinfectant purchase on 612123 with the PCA, on 6121 without it, as the vaccines", async () => {
    const on = purchase(a.disinfectant, a.supplier, 4, "35000"); // 4 cans at 350,00
    const off = purchase(b.disinfectant, b.supplier, 4, "35000");
    expect(await statuses(withPca, on)).toEqual(["applied"]);
    expect(await statuses(noPca, off)).toEqual(["applied"]);
    await postPending(withPca);
    await postPending(noPca);
    expect(await linesOf("inventory", (on.payload as { id: string }).id)).toEqual([["612123", 140_000n, 0n], ["4411", 0n, 140_000n]]);
    expect(await linesOf("inventory", (off.payload as { id: string }).id)).toEqual([["6121", 140_000n, 0n], ["4411", 0n, 140_000n]]);
  });

  it("posts an insured expense on its contract's 6134 leaf, 61348 without one, and the vet's fee on 613651 / 61365 (FQ24)", async () => {
    const cases = [
      ["insurance_multirisk", "61341", "61341"],
      ["insurance_operating", "61343", "61343"],
      ["insurance_transport", "61345", "61345"],
      ["insurance", "61348", "61348"],
      ["vet_fees", "613651", "61365"],
    ] as const;
    for (const [category, pcaAccount, cgncAccount] of cases) {
      const on = expense(a.box, category, "420000");
      const off = expense(b.box, category, "420000");
      expect(await statuses(withPca, m(F.recordExpense, on)), category).toEqual(["applied"]);
      expect(await statuses(noPca, m(F.recordExpense, off)), category).toEqual(["applied"]);
      expect(await linesOf("finance", on.id), category).toEqual([[pcaAccount, 420_000n, 0n], ["5161", 0n, 420_000n]]);
      expect(await linesOf("finance", off.id), category).toEqual([[cgncAccount, 420_000n, 0n], ["5161", 0n, 420_000n]]);
    }
  });

  // Before T128, 6134 and 6136 were leaves; they have sub-accounts now (FN4). Such an entry is written directly here (no
  // rule posts there any more); its reversal mirrors it on its own accounts, the new version goes on the new leaf.
  const posted = async (ctx: TenantContext, box: string, sourceId: string, account: string, amount: bigint, journal: "CA" | "OD") => {
    const entity = (await listLegalEntities(ctx))[0].id;
    await db.$transaction(async (tx) => {
      const id = journal === "OD" ? sourceId : uuidv7();
      await tx.journalEntry.create({ data: { id, organizationId: ctx.organizationId, legalEntityId: entity, journal, day: new Date("2026-03-03T00:00:00Z"), label: "Avant T128", sourceModule: "finance", sourceId, sourceVersion: 1, createdBy: ctx.userId } });
      await tx.journalLine.createMany({
        data: [
          { organizationId: ctx.organizationId, entryId: id, account, debitCentimes: amount, creditCentimes: 0n },
          { organizationId: ctx.organizationId, entryId: id, account: "5161", debitCentimes: 0n, creditCentimes: amount, treasuryId: box },
        ],
      });
    });
  };
  const oldExpense = async (ctx: TenantContext, box: string) => {
    const e = expense(box, "vet_fees", "80000");
    await db.expense.create({ data: { id: e.id, organizationId: ctx.organizationId, day: new Date(`${e.day}T00:00:00Z`), category: "vet_fees", amountCentimes: 80_000n, paidFrom: "cash", treasuryId: box, recordedBy: ctx.userId } });
    await posted(ctx, box, e.id, "6136", 80_000n, "CA");
    return e;
  };
  // The source's entries and their reversals (which carry no source), in the order posted (UUIDv7), each line by account.
  const allLinesOf = async (sourceId: string) => {
    const own = await db.journalEntry.findMany({ where: { sourceModule: "finance", sourceId }, select: { id: true } });
    const entries = await db.journalEntry.findMany({ where: { OR: [{ id: { in: own.map((e) => e.id) } }, { reversesId: { in: own.map((e) => e.id) } }] }, include: { lines: true }, orderBy: { id: "asc" } });
    return entries.map((e) => e.lines.map((l) => [l.account, l.debitCentimes, l.creditCentimes]).sort(([x], [y]) => String(x).localeCompare(String(y))));
  };

  it("corrects an expense posted on 6136 before T128: reversed on 6136, the new version on 613651 (61365 with the PCA off)", async () => {
    for (const [ctx, box, account] of [[withPca, a.box, "613651"], [noPca, b.box, "61365"]] as const) {
      const old = await oldExpense(ctx, box);
      expect(await statuses(ctx, m(F.correctExpense, { ...old, amountCentimes: "90000" })), account).toEqual(["applied"]);
      expect(await allLinesOf(old.id), account).toEqual([
        [["5161", 0n, 80_000n], ["6136", 80_000n, 0n]],
        [["5161", 80_000n, 0n], ["6136", 0n, 80_000n]], // the reversal, on the account it was posted on
        [["5161", 0n, 90_000n], [account, 90_000n, 0n]],
      ]);
    }
  });

  it("cancels an expense posted on 6136 before T128, and a manual entry on 6134: each reversed on its own accounts", async () => {
    const old = await oldExpense(withPca, a.box);
    expect(await statuses(withPca, m(F.cancelExpense, { expenseId: old.id }))).toEqual(["applied"]);
    expect(await allLinesOf(old.id)).toEqual([
      [["5161", 0n, 80_000n], ["6136", 80_000n, 0n]],
      [["5161", 80_000n, 0n], ["6136", 0n, 80_000n]],
    ]);

    const manual = uuidv7();
    await posted(withPca, a.box, manual, "6134", 120_000n, "OD");
    await db.manualEntry.create({ data: { id: manual, organizationId: withPca.organizationId, createdBy: withPca.userId } });
    expect(await reverseEntry(withPca, manual)).toMatchObject({ ok: true });
    expect(await allLinesOf(manual)).toEqual([
      [["5161", 0n, 120_000n], ["6134", 120_000n, 0n]],
      [["5161", 120_000n, 0n], ["6134", 0n, 120_000n]],
    ]);
  });

  it("still posts nothing new on 6134: a manual entry there is refused (FN4)", async () => {
    const entity = (await listLegalEntities(withPca))[0].id;
    const r = await db.$transaction((tx) => postEntry(tx, withPca, { id: uuidv7(), legalEntityId: entity, journal: "OD", day: "2026-03-04" as FarmDay, label: "Assurance", reversesId: null, lines: [{ account: "6134", debit: 1n, credit: 0n }, { account: "5161", debit: 0n, credit: 1n, treasuryId: a.box }] }));
    expect(r).toEqual({ ok: false, error: "UNKNOWN_ACCOUNT" });
  });
});
