import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, postPending } from "@/modules/finance";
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
    );
  const purchase = (stockItemId: string, supplierId: string, quantity: number, unitPriceCentimes: string) =>
    m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId, stockItemId, day: "2026-03-02", quantity, unitPriceCentimes, paidCentimes: "0", dueOn: null });
  const expense = (box: string, category: string, amountCentimes: string) => ({ id: uuidv7(), day: "2026-03-03", category, amountCentimes, vatCentimes: "0", paidFrom: "cash", treasuryId: box, note: null, batchId: null, serviceMonth: null });
  const a = { box: uuidv7(), farm: uuidv7(), supplier: uuidv7(), trays: uuidv7(), crates: uuidv7(), vaccine: uuidv7() };
  const b = { box: uuidv7(), farm: uuidv7(), supplier: uuidv7(), trays: uuidv7(), crates: uuidv7(), vaccine: uuidv7() };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [withPca, noPca] = await twoTenants();
    expect(await changeAccountingChoices(withPca, (await listLegalEntities(withPca))[0].id, { books: "ledger", pcaOverlay: true, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(await changeAccountingChoices(noPca, (await listLegalEntities(noPca))[0].id, { books: "ledger", pcaOverlay: false, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    expect(await setUp(withPca, a)).toEqual(Array(6).fill("applied"));
    expect(await setUp(noPca, b)).toEqual(Array(6).fill("applied"));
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

  it("refuses to correct or cancel an expense posted on 6136 before T128, which its reversal can't use (FN4)", async () => {
    // An expense posted before T128, when 6136 was a leaf: its entry is written directly (no rule posts there any more).
    const old = expense(a.box, "vet_fees", "80000");
    const entity = (await listLegalEntities(withPca))[0].id;
    await db.expense.create({ data: { id: old.id, organizationId: withPca.organizationId, day: new Date(`${old.day}T00:00:00Z`), category: "vet_fees", amountCentimes: 80_000n, paidFrom: "cash", treasuryId: a.box, recordedBy: withPca.userId } });
    await db.$transaction(async (tx) => {
      const id = uuidv7();
      await tx.journalEntry.create({ data: { id, organizationId: withPca.organizationId, legalEntityId: entity, journal: "CA", day: new Date(`${old.day}T00:00:00Z`), label: "Dépense", sourceModule: "finance", sourceId: old.id, sourceVersion: 1, createdBy: withPca.userId } });
      await tx.journalLine.createMany({
        data: [
          { organizationId: withPca.organizationId, entryId: id, account: "6136", debitCentimes: 80_000n, creditCentimes: 0n },
          { organizationId: withPca.organizationId, entryId: id, account: "5161", debitCentimes: 0n, creditCentimes: 80_000n, treasuryId: a.box },
        ],
      });
    });
    // A business refusal the phone shows and drops, never a failure that would hold its outbox (and what follows) forever.
    expect(await statuses(withPca, m(F.correctExpense, { ...old, amountCentimes: "90000" }), m(F.cancelExpense, { expenseId: old.id }))).toEqual(["EXPENSE_ACCOUNT_SUBDIVIDED", "EXPENSE_ACCOUNT_SUBDIVIDED"]);
    expect(await linesOf("finance", old.id)).toEqual([["6136", 80_000n, 0n], ["5161", 0n, 80_000n]]);
  });
});
