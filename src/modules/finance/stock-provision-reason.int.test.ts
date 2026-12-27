import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { changeAccountingChoices, closeFiscalYear, closePreview, runClose, saveYearEndValues } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// SPEC-finance FC5, FQ20 (T131; the accountant's opinion of 2026-12-16, CGI art. 10-I-F-2°): a bought stock's current
// value below cost carries the reason for its provision. §7: 20 t of feed for 98 400,00, lowered to 97 300,00.
const clock = fixedClock("2028-06-15T10:00:00Z");
const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2026-11-05T08:00:00+01:00" });
const purchase = (supplierId: string, stockItemId: string, day: string, quantity: number, unitPriceCentimes: string) =>
  m("inventory.recordPurchase", { id: uuidv7(), movementId: uuidv7(), supplierId, stockItemId, day, quantity, unitPriceCentimes, paidCentimes: "0", vatCentimes: "0", dueOn: null });
const item = (id: string, farmId: string) => m("inventory.createStockItem", { id, farmId, productId: null, kind: "feed", name: "Croissance", unit: "kg", lot: null, expiresOn: null });

/** Every line posted for a source, its versions and their cancellations: [day, account, debit, credit]. */
async function linesOf(sourceId: string) {
  const ids = (await db.journalEntry.findMany({ where: { sourceModule: "finance", sourceId }, select: { id: true } })).map((e) => e.id);
  const lines = await db.journalLine.findMany({ where: { entry: { OR: [{ id: { in: ids } }, { reversesId: { in: ids } }] } }, include: { entry: true }, orderBy: [{ entry: { id: "asc" } }, { debitCentimes: "desc" }, { account: "asc" }] });
  return lines.map((l) => [l.entry.day.toISOString().slice(0, 10), l.account, l.debitCentimes, l.creditCentimes]);
}

describe("a bought stock's provision at the close needs its reason (SPEC-finance FC5, FQ20, T131)", () => {
  let owner: TenantContext, other: TenantContext, entity: string, otherEntity: string;
  const ids = { farm: uuidv7(), supplier: uuidv7(), feed: uuidv7(), otherFarm: uuidv7(), otherSupplier: uuidv7(), otherFeed: uuidv7() };
  const reason = "Sacs mouillés, aliment moisi";
  const line = async (ctx: TenantContext, year: number) => {
    const preview = await closePreview(ctx, year, clock);
    if (!preview.ok) throw new Error(preview.error);
    return preview.value.stocks[0];
  };
  /** A value typed before T131: no reason. */
  const typedBefore = (ctx: TenantContext, legalEntityId: string, day: string, subjectId: string, valueCentimes: bigint) =>
    db.yearEndValue.create({ data: { id: uuidv7(), organizationId: ctx.organizationId, legalEntityId, day: new Date(`${day}T00:00:00Z`), kind: "stock", subjectId, valueCentimes, updatedBy: ctx.userId } });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    owner = await tenant("+212600000001", "Ferme A");
    other = await tenant("+212600000002", "Ferme B");
    entity = (await listLegalEntities(owner))[0].id;
    otherEntity = (await listLegalEntities(other))[0].id;
    for (const [ctx, id] of [[owner, entity], [other, otherEntity]] as const) {
      expect(await changeAccountingChoices(ctx, id, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
    }
    const mine = await push(
      owner,
      [
        m("farm-registry.createFarm", { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("inventory.createSupplier", { id: ids.supplier, name: "Alf", phone: null }),
        item(ids.feed, ids.farm),
        purchase(ids.supplier, ids.feed, "2026-03-01", 10_000_000, "480"),
        purchase(ids.supplier, ids.feed, "2026-10-01", 10_000_000, "504"), // 98 400,00 for 20 t
      ],
      registry,
    );
    const theirs = await push(
      other,
      [
        m("farm-registry.createFarm", { id: ids.otherFarm, name: "Ferme Rif", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("inventory.createSupplier", { id: ids.otherSupplier, name: "Alf", phone: null }),
        item(ids.otherFeed, ids.otherFarm),
        purchase(ids.otherSupplier, ids.otherFeed, "2025-06-01", 1_000_000, "500"), // 5 000,00 for 1 t
      ],
      registry,
    );
    expect([...mine.results, ...theirs.results].filter((r) => r.status !== "applied")).toEqual([]);
  });

  it("refuses a value below cost without its reason and saves nothing; saves it with one, audited; keeps no reason without a provision", async () => {
    const save = (value: string, why?: string) => saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: value }, ...(why !== undefined && { reasons: { [ids.feed]: why } }) });
    expect(await save("97 300")).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" });
    expect(await save("97 300", "   ")).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" }); // blank
    expect(await save("97 300", "x".repeat(501))).toEqual({ ok: false, error: "INVALID_INPUT" }); // 500 characters at most
    expect(await db.yearEndValue.count({ where: { organizationId: owner.organizationId } })).toBe(0);
    for (const role of ["manager", "accountant", "worker"] as const) {
      expect(await saveYearEndValues({ ...owner, role }, { year: 2026, values: { [ids.feed]: "97 300" }, reasons: { [ids.feed]: reason } }), role).toEqual({ ok: false, error: "FORBIDDEN" });
    }

    expect(await save("97 300", reason)).toEqual({ ok: true, value: 1 });
    expect(await line(owner, 2026)).toMatchObject({ cost: 9_840_000n, current: 9_730_000n, reason, provision: 110_000n, toConfirm: false });
    expect(await save("97 300,00", reason)).toEqual({ ok: true, value: 0 }); // the same
    expect(await save("97 300", "Aliment périmé le 20 décembre")).toEqual({ ok: true, value: 1 }); // another reason
    expect(await save("98 400", "Aliment périmé le 20 décembre")).toEqual({ ok: true, value: 1 }); // at cost: the reason is not kept
    expect(await db.yearEndValue.findFirstOrThrow({ where: { organizationId: owner.organizationId } })).toMatchObject({ valueCentimes: 9_840_000n, reason: null });
    expect(await save("")).toEqual({ ok: true, value: 1 }); // back at cost

    const audits = await db.auditEvent.findMany({ where: { entity: "YearEndValue", organizationId: owner.organizationId }, orderBy: { id: "asc" }, select: { action: true, before: true, after: true } });
    const at = (valueCentimes: string, why: string | null) => ({ day: "2026-12-31", subjectId: ids.feed, valueCentimes, reason: why });
    expect(audits).toEqual([
      { action: "create", before: null, after: at("9730000", reason) },
      { action: "update", before: at("9730000", reason), after: at("9730000", "Aliment périmé le 20 décembre") },
      { action: "update", before: at("9730000", "Aliment périmé le 20 décembre"), after: at("9840000", null) },
      { action: "delete", before: at("9840000", null), after: null },
    ]);
  });

  it("refuses the run while a value typed before T131 leaves a provision without a reason, then posts it once the reason is typed", async () => {
    await typedBefore(owner, entity, "2026-12-31", ids.feed, 9_730_000n);
    expect(await line(owner, 2026)).toMatchObject({ provision: 110_000n, reason: null, toConfirm: true });
    expect(await runClose(owner, { year: 2026 }, clock)).toEqual({ ok: false, error: "STOCK_VALUE_UNCONFIRMED" });
    expect(await db.journalEntry.count({ where: { legalEntityId: entity } })).toBe(0);
    // Saving the form again without it: refused, even the value unchanged.
    expect(await saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: "97 300" } })).toEqual({ ok: false, error: "PROVISION_REASON_REQUIRED" });
    expect(await saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: "97 300" }, reasons: { [ids.feed]: reason } })).toEqual({ ok: true, value: 1 });
    expect(await runClose(owner, { year: 2026 }, clock)).toEqual({ ok: true, value: 2 }); // stock and provision
    expect(await linesOf(`close:provision:${entity}:2026`)).toEqual([["2026-12-31", "61961", 110_000n, 0n], ["2026-12-31", "3912", 0n, 110_000n]]);
  });

  it("after the run, an open year's provision posted without its reason: the owner may still type the reason, nothing else", async () => {
    await db.yearEndValue.updateMany({ where: { organizationId: owner.organizationId }, data: { reason: null } }); // as if posted before T131
    expect(await runClose(owner, { year: 2026 }, clock)).toEqual({ ok: false, error: "STOCK_VALUE_UNCONFIRMED" });
    expect(await saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: "97 300" }, reasons: { [ids.feed]: reason } })).toEqual({ ok: true, value: 1 });
    expect(await runClose(owner, { year: 2026 }, clock)).toEqual({ ok: true, value: 0 }); // the same figures
    expect(await saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: "90 000" }, reasons: { [ids.feed]: reason } })).toEqual({ ok: false, error: "COUNT_FROZEN" });
    expect(await saveYearEndValues(owner, { year: 2026, values: { [ids.feed]: "97 300" }, reasons: { [ids.feed]: "Autre motif" } })).toEqual({ ok: false, error: "COUNT_FROZEN" });
  });

  it("a closed year is neither recomputed nor refused: its provision without a reason stays as posted", async () => {
    expect(await saveYearEndValues(other, { year: 2025, values: { [ids.otherFeed]: "4 000" }, reasons: { [ids.otherFeed]: "Aliment périmé" } })).toEqual({ ok: true, value: 1 });
    expect(await runClose(other, { year: 2025 }, clock)).toEqual({ ok: true, value: 2 });
    expect(await closeFiscalYear(other, { year: 2025 }, clock)).toMatchObject({ ok: true });
    await db.yearEndValue.updateMany({ where: { organizationId: other.organizationId }, data: { reason: null } }); // as if closed before T131
    const posted = await linesOf(`close:provision:${otherEntity}:2025`);
    expect(posted).toEqual([["2025-12-31", "61961", 100_000n, 0n], ["2025-12-31", "3912", 0n, 100_000n]]);

    expect(await runClose(other, { year: 2025 }, clock)).toEqual({ ok: false, error: "PERIOD_LOCKED" }); // not STOCK_VALUE_UNCONFIRMED
    expect(await closeFiscalYear(other, { year: 2025 }, clock)).toEqual({ ok: true, value: 0 });
    expect(await linesOf(`close:provision:${otherEntity}:2025`)).toEqual(posted);
    expect(await db.journalEntry.count({ where: { sourceId: `close:provision:${otherEntity}:2025` } })).toBe(1);
  });
});
