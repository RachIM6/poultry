import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import {
  changeAccountingChoices,
  closeFiscalYear,
  closePreview,
  createFixedAsset,
  createSubsidy,
  disposeFixedAsset,
  receiveSubsidy,
  runClose,
  subsidyRegister,
} from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant, twoTenants } from "@/test/tenant";

// T122 (SPEC-finance FC2, FQ17, FQ28; the accountant's opinion of 2026-12-16): a subsidy granted before it is received
// (34511), the clearing of 1311 against 1319 once released in full, and the rest released on a disposal's day.
const clock = fixedClock("2028-06-15T10:00:00Z");
const OK = { ok: true, value: undefined };
// SPEC-finance §7.1 A's generator and §7.1 E's land.
const generator = () => ({ id: uuidv7(), label: "Groupe électrogène", category: "equipment", acquiredOn: "2026-09-18", inServiceOn: "2026-09-18", amountCentimes: "4735000", lifeMonths: 84, paidWith: "cash" });
const land = () => ({ id: uuidv7(), label: "Terrain", category: "land", acquiredOn: "2026-09-01", inServiceOn: "2026-09-01", amountCentimes: "3000000", lifeMonths: null, paidWith: "cash" });
const subsidy = (treasuryId: string, assetIds: string[], more: object) => ({ id: uuidv7(), label: "Aide à l’équipement", grantor: "Fonds de développement agricole", amountCentimes: "1420500", treasuryId, assetIds, ...more });
const linesOf = async (sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceModule: "finance", sourceId } }, include: { entry: true }, orderBy: [{ entry: { id: "asc" } }, { debitCentimes: "desc" }] })).map((l) => [
    l.entry.sourceVersion,
    l.entry.journal,
    l.entry.day.toISOString().slice(0, 10),
    l.account,
    l.debitCentimes,
    l.creditCentimes,
  ]);
/** An account's balance (debit − credit) in an organisation's books, to a day. */
const balance = async (ctx: TenantContext, account: string, to = "2099-12-31") => {
  const r = await db.journalLine.aggregate({ where: { organizationId: ctx.organizationId, account, entry: { day: { lte: new Date(`${to}T00:00:00Z`) } } }, _sum: { debitCentimes: true, creditCentimes: true } });
  return (r._sum.debitCentimes ?? 0n) - (r._sum.creditCentimes ?? 0n);
};
const ledger = async (ctx: TenantContext) => {
  const entity = (await listLegalEntities(ctx))[0].id;
  expect(await changeAccountingChoices(ctx, entity, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1 })).toMatchObject({ ok: true });
  return entity;
};

describe("investment subsidies granted, cleared and disposed of (SPEC-finance FC2, FQ17, FQ28, T122)", () => {
  let granted: TenantContext, cashBook: TenantContext, cleared: TenantContext, disposed: TenantContext, waiting: TenantContext;
  const banks = { granted: uuidv7(), cashBook: uuidv7(), cleared: uuidv7(), disposed: uuidv7(), waiting: uuidv7() };

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [granted, cashBook] = await twoTenants(); // the second keeps the receipts-and-expenses book (FN1)
    cleared = await tenant("+212600000003", "Ferme C");
    disposed = await tenant("+212600000004", "Ferme D");
    waiting = await tenant("+212600000005", "Ferme E");
    for (const ctx of [granted, cleared, disposed, waiting]) await ledger(ctx);
    await db.treasuryAccount.createMany({
      data: [
        { id: banks.granted, organizationId: granted.organizationId, kind: "bank", name: "Banque Populaire" },
        { id: banks.cashBook, organizationId: cashBook.organizationId, kind: "bank", name: "CIH" },
        { id: banks.cleared, organizationId: cleared.organizationId, kind: "bank", name: "Attijariwafa" },
        { id: banks.disposed, organizationId: disposed.organizationId, kind: "bank", name: "BMCE" },
        { id: banks.waiting, organizationId: waiting.organizationId, kind: "bank", name: "Al Barid Bank" },
      ],
    });
  });

  it("grant → close → receipt: D 34511 / C 1311 on the grant day, released from that year, then D 5141 / C 34511", async () => {
    const asset = generator();
    expect(await createFixedAsset(granted, asset, clock)).toEqual(OK);
    const s = subsidy(banks.granted, [asset.id], { grantedOn: "2026-10-05", receivedOn: null });
    expect(await createSubsidy(granted, s, clock)).toEqual(OK);
    expect(await createSubsidy(granted, s, clock)).toEqual(OK); // the same form twice: one grant entry
    expect(await linesOf(`subsidy:${s.id}:grant`)).toEqual([
      [1, "OD", "2026-10-05", "34511", 1_420_500n, 0n],
      [1, "OD", "2026-10-05", "1311", 0n, 1_420_500n],
    ]);
    expect(await linesOf(`subsidy:${s.id}:receipt`)).toEqual([]);
    expect(await runClose(granted, { year: 2026 }, clock)).toEqual({ ok: true, value: 2 }); // depreciation and the release
    expect((await linesOf(`close:subsidy:${(await listLegalEntities(granted))[0].id}:2026`)).map((l) => [l[3], l[4], l[5]])).toEqual([["1319", 67_643n, 0n], ["7577", 0n, 67_643n]]); // §7.1 A from the grant's year
    expect(await balance(granted, "34511", "2026-12-31")).toBe(1_420_500n); // the balance sheet's receivable at the close

    expect(await receiveSubsidy(granted, { subsidyId: s.id, day: "2026-10-01" }, clock)).toEqual({ ok: false, error: "RECEIPT_BEFORE_GRANT" });
    expect(await receiveSubsidy(granted, { subsidyId: s.id, day: "2028-06-20" }, clock)).toEqual({ ok: false, error: "DAY_IN_FUTURE" });
    expect(await receiveSubsidy({ ...granted, role: "manager" }, { subsidyId: s.id, day: "2027-02-10" }, clock)).toEqual({ ok: false, error: "FORBIDDEN" });
    expect(await receiveSubsidy(cashBook, { subsidyId: s.id, day: "2027-02-10" }, clock)).toEqual({ ok: false, error: "NOT_FOUND" }); // another organisation's
    expect(await receiveSubsidy(granted, { subsidyId: s.id, day: "2027-02-10" }, clock)).toEqual(OK);
    expect(await receiveSubsidy(granted, { subsidyId: s.id, day: "2027-02-10" }, clock)).toEqual(OK); // a retry
    expect(await receiveSubsidy(granted, { subsidyId: s.id, day: "2027-02-11" }, clock)).toEqual({ ok: false, error: "SUBSIDY_ALREADY_RECEIVED" });
    expect(await linesOf(`subsidy:${s.id}:receipt`)).toEqual([
      [1, "BQ", "2027-02-10", "5141", 1_420_500n, 0n],
      [1, "BQ", "2027-02-10", "34511", 0n, 1_420_500n],
    ]);
    expect(await balance(granted, "34511")).toBe(0n);
    expect(await db.auditEvent.count({ where: { entity: "Subsidy", entityId: s.id, action: "receive" } })).toBe(1);

    // Granted and received later, in one form: both entries. Received the day granted: today's single entry.
    const both = subsidy(banks.granted, [asset.id], { amountCentimes: "100000", grantedOn: "2027-03-01", receivedOn: "2027-04-02" });
    expect(await createSubsidy(granted, both, clock)).toEqual(OK);
    expect((await linesOf(`subsidy:${both.id}:grant`)).map((l) => [l[2], l[3]])).toEqual([["2027-03-01", "34511"], ["2027-03-01", "1311"]]);
    expect((await linesOf(`subsidy:${both.id}:receipt`)).map((l) => [l[2], l[3]])).toEqual([["2027-04-02", "5141"], ["2027-04-02", "34511"]]);
    const atOnce = subsidy(banks.granted, [asset.id], { amountCentimes: "100000", grantedOn: "2027-05-03", receivedOn: "2027-05-03" });
    expect(await createSubsidy(granted, atOnce, clock)).toEqual(OK);
    expect(await linesOf(`subsidy:${atOnce.id}:grant`)).toEqual([]);
    expect((await linesOf(`subsidy:${atOnce.id}:receipt`)).map((l) => l[3])).toEqual(["5141", "1311"]);
    expect(await createSubsidy(granted, subsidy(banks.granted, [asset.id], { grantedOn: "2027-05-03", receivedOn: "2027-05-02" }), clock)).toEqual({ ok: false, error: "RECEIPT_BEFORE_GRANT" });
    expect(await createSubsidy(granted, subsidy(banks.granted, [asset.id], { receivedOn: null }), clock)).toEqual({ ok: false, error: "INVALID_INPUT" }); // no day at all

    const register = await subsidyRegister(granted);
    expect(register.ok && register.value.subsidies.map((x) => [x.grantedOn, x.receivedOn, x.years[0].from])).toEqual([
      ["2026-10-05", "2027-02-10", "2026-01-01"],
      ["2027-03-01", "2027-04-02", "2027-01-01"],
      ["2027-05-03", "2027-05-03", "2027-01-01"],
    ]);
  });

  it("a cash_book entity posts no grant; its receipt, when it comes, is D 5141 / C 1311 as before", async () => {
    const asset = generator();
    expect(await createFixedAsset(cashBook, asset, clock)).toEqual(OK);
    const s = subsidy(banks.cashBook, [asset.id], { grantedOn: "2026-10-05", receivedOn: null });
    expect(await createSubsidy(cashBook, s, clock)).toEqual(OK);
    expect(await linesOf(`subsidy:${s.id}:grant`)).toEqual([]);
    expect(await receiveSubsidy(cashBook, { subsidyId: s.id, day: "2027-02-10" }, clock)).toEqual(OK);
    expect(await linesOf(`subsidy:${s.id}:receipt`)).toEqual([
      [1, "BQ", "2027-02-10", "5141", 1_420_500n, 0n],
      [1, "BQ", "2027-02-10", "1311", 0n, 1_420_500n],
    ]);
  });

  it("full release → clearing: D 1311 / C 1319 by the close run that completes it, once; one released before, at the next run", async () => {
    const entity = (await listLegalEntities(cleared))[0].id;
    // A 12-month asset in service on 1 Jan 2026: its 6 000,00 subsidy is released in full by the 2026 close.
    const short = { ...generator(), label: "Abreuvoirs", acquiredOn: "2026-01-01", inServiceOn: "2026-01-01", amountCentimes: "1200000", lifeMonths: 12 };
    expect(await createFixedAsset(cleared, short, clock)).toEqual(OK);
    const s = subsidy(banks.cleared, [short.id], { amountCentimes: "600000", receivedOn: "2026-01-10" });
    expect(await createSubsidy(cleared, s, clock)).toEqual(OK);
    expect(await runClose(cleared, { year: 2026 }, clock)).toEqual({ ok: true, value: 3 }); // depreciation, release, clearing
    expect((await linesOf(`close:subsidy:${entity}:2026`)).map((l) => [l[3], l[4], l[5]])).toEqual([["1319", 600_000n, 0n], ["7577", 0n, 600_000n]]);
    expect(await linesOf(`subsidy:${s.id}:clearing`)).toEqual([
      [1, "OD", "2026-12-31", "1311", 600_000n, 0n],
      [1, "OD", "2026-12-31", "1319", 0n, 600_000n],
    ]);
    expect(await runClose(cleared, { year: 2026 }, clock)).toEqual({ ok: true, value: 0 }); // once
    expect([await balance(cleared, "1311"), await balance(cleared, "1319")]).toEqual([0n, 0n]);

    // Released in full by the end of 2026, but no close run since (as a subsidy released before T122): the next run clears it.
    const late = { ...short, id: uuidv7(), label: "Mangeoires" };
    expect(await createFixedAsset(cleared, late, clock)).toEqual(OK);
    const before = subsidy(banks.cleared, [late.id], { label: "Aide ancienne", amountCentimes: "300000", receivedOn: "2026-01-10" });
    expect(await createSubsidy(cleared, before, clock)).toEqual(OK);
    expect(await runClose(cleared, { year: 2027 }, clock)).toEqual({ ok: true, value: 1 }); // nothing to release in 2027: the clearing alone
    expect((await linesOf(`subsidy:${before.id}:clearing`)).map((l) => [l[2], l[3], l[4], l[5]])).toEqual([["2027-12-31", "1311", 300_000n, 0n], ["2027-12-31", "1319", 0n, 300_000n]]);
    expect(await runClose(cleared, { year: 2027 }, clock)).toEqual({ ok: true, value: 0 });
    expect(await db.journalEntry.count({ where: { sourceId: { endsWith: ":clearing" }, organizationId: cleared.organizationId } })).toBe(2);
  });

  it("FC2: the year close waits for a clearing still due (CLOSE_RUN_PENDING), and closes once the run has posted it", async () => {
    // An asset brought in at the books' opening on 1 Jan 2027, fully depreciated in 2025; its subsidy, received in 2025,
    // released in full by then and never cleared (as one released before T122). Nothing else is left to run for 2027:
    // the clearing alone holds the close.
    const entity = (await listLegalEntities(waiting))[0].id;
    const short = { ...generator(), label: "Abreuvoirs", acquiredOn: "2025-01-01", inServiceOn: "2025-01-01", amountCentimes: "1200000", lifeMonths: 12, paidWith: null, opening: { on: "2027-01-01", accumulatedCentimes: "1200000" } };
    expect(await createFixedAsset(waiting, short, clock)).toEqual(OK);
    const s = subsidy(banks.waiting, [short.id], { amountCentimes: "600000", receivedOn: "2025-01-10" });
    expect(await createSubsidy(waiting, s, clock)).toEqual(OK);
    const preview = await closePreview(waiting, 2027, clock);
    expect(preview.ok && preview.value.entries.filter((e) => e.action !== "none")).toEqual([]);

    expect(await closeFiscalYear(waiting, { year: 2027 }, clock)).toEqual({ ok: false, error: "CLOSE_RUN_PENDING" });
    expect(await db.fiscalYearClose.count({ where: { legalEntityId: entity } })).toBe(0);
    expect(await runClose(waiting, { year: 2027 }, clock)).toEqual({ ok: true, value: 1 }); // the clearing alone
    expect((await linesOf(`subsidy:${s.id}:clearing`)).map((l) => [l[2], l[3], l[4], l[5]])).toEqual([["2027-12-31", "1311", 600_000n, 0n], ["2027-12-31", "1319", 0n, 600_000n]]);
    expect(await closeFiscalYear(waiting, { year: 2027 }, clock)).toMatchObject({ ok: true });
  });

  it("§7.1 J: disposal of one of two subsidised assets releases its share on the day; the other's later disposal releases the rest and clears", async () => {
    const entity = (await listLegalEntities(disposed))[0].id;
    const [plot, engine] = [land(), generator()];
    for (const a of [plot, engine]) expect(await createFixedAsset(disposed, a, clock)).toEqual(OK);
    const s = subsidy(banks.disposed, [plot.id, engine.id], { amountCentimes: "2000000", receivedOn: "2026-10-05" }); // §7.1 E 3
    expect(await createSubsidy(disposed, s, clock)).toEqual(OK);
    expect(await runClose(disposed, { year: 2026 }, clock)).toEqual({ ok: true, value: 2 });
    expect(await runClose(disposed, { year: 2027 }, clock)).toEqual({ ok: true, value: 2 }); // 1 358,70 then 2 524,71: 3 883,41 released

    const sale = { assetId: engine.id, day: "2028-03-15", priceCentimes: "3000000", receivedIn: "bank", treasuryId: banks.disposed };
    expect(await disposeFixedAsset(disposed, sale, clock)).toEqual(OK);
    expect(await disposeFixedAsset(disposed, sale, clock)).toEqual(OK); // a retry posts nothing more
    expect(await linesOf(`subsidy:${s.id}:disposal:${engine.id}`)).toEqual([
      [1, "OD", "2028-03-15", "1319", 991_104n, 0n],
      [1, "OD", "2028-03-15", "7577", 0n, 991_104n],
    ]);
    expect(await db.subsidyAsset.findUniqueOrThrow({ where: { subsidyId_assetId: { subsidyId: s.id, assetId: engine.id } } })).toMatchObject({ disposalReleaseCentimes: 991_104n });
    expect(await linesOf(`subsidy:${s.id}:clearing`)).toEqual([]); // the land's part goes on
    expect(await runClose(disposed, { year: 2028 }, clock)).toEqual({ ok: true, value: 1 }); // the generator's depreciation was the disposal's
    expect((await linesOf(`close:subsidy:${entity}:2028`)).map((l) => [l[3], l[4], l[5]])).toEqual([["1319", 77_570n, 0n], ["7577", 0n, 77_570n]]); // the land's tenth, not the generator's share again

    // The land sold too, on 20 May 2028: its part 7 756,95 less 2 tenths, and the subsidy is cleared on that day.
    expect(await disposeFixedAsset(disposed, { ...sale, assetId: plot.id, day: "2028-05-20" }, clock)).toEqual(OK);
    expect((await linesOf(`subsidy:${s.id}:disposal:${plot.id}`)).map((l) => [l[3], l[4], l[5]])).toEqual([["1319", 620_555n, 0n], ["7577", 0n, 620_555n]]);
    expect(await linesOf(`subsidy:${s.id}:clearing`)).toEqual([
      [1, "OD", "2028-05-20", "1311", 2_000_000n, 0n],
      [1, "OD", "2028-05-20", "1319", 0n, 2_000_000n],
    ]);
    // The close runs again: the land's tenth is now the disposal's, so its release is reversed; no second clearing.
    expect(await runClose(disposed, { year: 2028 }, clock)).toEqual({ ok: true, value: 1 });
    expect(await db.journalEntry.count({ where: { sourceId: `subsidy:${s.id}:clearing` } })).toBe(1);
    expect([await balance(disposed, "1311"), await balance(disposed, "1319"), await balance(disposed, "7577")]).toEqual([0n, 0n, -2_000_000n]);
  });
});
