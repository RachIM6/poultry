import { readFileSync } from "node:fs";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { fixedClock } from "@/lib/kernel/clock";
import { pull, push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { readFile, storeFile } from "@/modules/documents";
import { listLegalEntities } from "@/modules/farm-registry";
import { attachExpenseReceipt, cashForecast, changeAccountingChoices, exportBooks, recordTransferOnline, treasuryOverview } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant, twoTenants } from "@/test/tenant";

const m = <P,>(type: string, payload: P) => ({ id: uuidv7(), type, payload, createdAt: "2026-03-10T08:00:00+01:00" });
const statuses = async (ctx: TenantContext, ...ms: { id: string; type: string; payload: unknown; createdAt: string }[]) =>
  (await push(ctx, ms, registry)).results.map((r) => (r.status === "rejected" ? r.messageKey : r.status));
const linesOf = async (sourceId: string) =>
  (await db.journalLine.findMany({ where: { entry: { sourceId } }, orderBy: [{ entry: { sourceVersion: "asc" } }, { debitCentimes: "desc" }] })).map((l) => [l.account, l.debitCentimes, l.creditCentimes, l.treasuryId]);

describe("treasury and quick expenses (SPEC-finance FN3, FN6, FX2, FX4, T32)", () => {
  let a: TenantContext, b: TenantContext;
  const box = uuidv7();
  const bank = uuidv7();
  const expense = (over: object = {}) =>
    m("finance.recordExpense", { id: uuidv7(), day: "2026-03-10", category: "electricity", amountCentimes: "120000", paidFrom: "cash", treasuryId: box, note: "Facture ONEE", ...over });

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    [a, b] = await twoTenants();
    expect(
      await statuses(a, m("finance.createTreasuryAccount", { id: box, kind: "cash", name: "Caisse ferme" }), m("finance.createTreasuryAccount", { id: bank, kind: "bank", name: "Banque Populaire" })),
    ).toEqual(["applied", "applied"]);
  });

  it("posts a quick expense recorded offline once, however many times the phone sends it", async () => {
    const e = expense();
    expect(await statuses(a, e)).toEqual(["applied"]);
    expect(await statuses(a, e)).toEqual(["applied"]); // the same mutation again: its stored result
    expect(await statuses(a, { ...e, id: uuidv7() })).toEqual(["errors.ALREADY_EXISTS"]); // the same expense, another mutation
    expect(await linesOf(e.payload.id)).toEqual([["612512", 120_000n, 0n, null], ["5161", 0n, 120_000n, box]]);
    expect(await db.journalEntry.count({ where: { sourceId: e.payload.id } })).toBe(1);
  });

  it("checks where it was paid from, and charges a credit expense to the supplier", async () => {
    expect(await statuses(a, expense({ paidFrom: "bank", treasuryId: box }))).toEqual(["errors.INVALID_INPUT"]); // a cash box isn't a bank
    expect(await statuses(b, expense())).toEqual(["errors.NOT_FOUND"]); // a's cash box
    const credit = expense({ category: "catching", paidFrom: "credit", treasuryId: null, amountCentimes: "80000" });
    expect(await statuses(a, credit)).toEqual(["applied"]);
    expect(await linesOf(credit.payload.id)).toEqual([["612612", 80_000n, 0n, null], ["4411", 0n, 80_000n, null]]);
  });

  it("moves cash to the bank through 5115, and shows each account's balance", async () => {
    const t = m("finance.recordTransfer", { id: uuidv7(), day: "2026-03-11", amountCentimes: "50000", fromId: box, toId: bank });
    expect(await statuses(a, t)).toEqual(["applied"]);
    expect(await linesOf(t.payload.id)).toEqual([["5115", 50_000n, 0n, null], ["5161", 0n, 50_000n, box], ["5141", 50_000n, 0n, bank], ["5115", 0n, 50_000n, null]]);
    const overview = await treasuryOverview(a, "2026-03");
    if (!overview.ok) throw new Error(overview.error);
    expect(overview.value.accounts.map((x) => [x.name, x.balanceCentimes])).toEqual([["Banque Populaire", 50_000n], ["Caisse ferme", -170_000n]]);
    expect(overview.value.movements).toHaveLength(3); // the expense's and both sides of the transfer, on 51xx
  });

  it("attaches an expense's receipt once, shows it on the treasury and puts it in the accountant's zip (FN10, FN18)", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
    const e = expense({ day: "2026-03-12", category: "water", amountCentimes: "30000" });
    expect(await statuses(a, e)).toEqual(["applied"]);
    expect(await storeFile({ ...a, role: "worker" }, "receipt", png)).toEqual({ ok: false, error: "FORBIDDEN" });
    const file = await storeFile(a, "receipt", png);
    if (!file.ok) throw new Error(file.error);
    expect(await attachExpenseReceipt(b, e.payload.id, file.value.id)).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await attachExpenseReceipt(a, e.payload.id, file.value.id)).toEqual({ ok: true, value: undefined });
    expect(await attachExpenseReceipt(a, e.payload.id, file.value.id)).toEqual({ ok: false, error: "FILE_ALREADY_ATTACHED" });
    expect(await readFile({ ...a, role: "worker" }, file.value.id)).toEqual({ ok: false, error: "NOT_FOUND" });
    const accountant = { ...a, role: "accountant" as const }; // SPEC-m5 PA5: reads the books, so their receipts, but adds none
    expect((await readFile(accountant, file.value.id)).ok).toBe(true);
    expect(await storeFile(accountant, "receipt", png)).toEqual({ ok: false, error: "FORBIDDEN" });
    expect(await attachExpenseReceipt(accountant, e.payload.id, file.value.id)).toEqual({ ok: false, error: "FORBIDDEN" });

    const pulled = (await pull(a, 0, registry)).changes.filter((c) => c.entity === "expense" && c.id === e.payload.id).map((c) => c.data);
    expect(pulled.at(-1)).toEqual({ ...(pulled[0] as object), receiptFileId: file.value.id }); // the phone gets the same expense, with its receipt

    const overview = await treasuryOverview(a, "2026-03");
    if (!overview.ok) throw new Error(overview.error);
    expect(overview.value.movements.map((x) => x.receipt)).toEqual([null, undefined, undefined, file.value.id]); // first expense, transfer, this one

    const entry = await db.journalEntry.findFirstOrThrow({ where: { sourceId: e.payload.id } });
    const zipped = await exportBooks(a, "2026-03");
    if (!zipped.ok) throw new Error(zipped.error);
    expect(zipped.value.zip.includes(`pieces/2026-03-12_${entry.id}.png`)).toBe(true);
    const accountantZip = await exportBooks(accountant, "2026-03");
    expect(accountantZip.ok && accountantZip.value.zip.includes(`pieces/2026-03-12_${entry.id}.png`)).toBe(true);
    const april = await exportBooks(a, "2026-04");
    if (!april.ok) throw new Error(april.error);
    expect(april.value.zip.includes("pieces/")).toBe(false); // only the month's entries bring their receipts
  });

  it("keeps workers out of every finance mutation and record", async () => {
    const worker = { ...a, role: "worker" as const };
    expect(await statuses(worker, expense())).toEqual(["errors.FORBIDDEN"]);
    expect(await statuses(worker, m("finance.createTreasuryAccount", { id: uuidv7(), kind: "cash", name: "x" }))).toEqual(["errors.FORBIDDEN"]);
    const pulled = (await pull(worker, 0, registry)).changes.map((c) => c.entity);
    expect(pulled.filter((e) => ["expense", "transfer", "treasuryAccount"].includes(e))).toEqual([]);
    expect(await treasuryOverview(worker, "2026-03")).toEqual({ ok: false, error: "FORBIDDEN" });
    expect((await pull(a, 0, registry)).changes.some((c) => c.entity === "expense")).toBe(true);
  });

  it("puts cash paid from no cash box on the only one (§9 defaults)", async () => {
    const before = await treasuryOverview(a, "2026-04");
    if (!before.ok) throw new Error(before.error);
    const e = expense({ day: "2026-04-02", amountCentimes: "25000", treasuryId: null }); // cash, no cash box named
    expect(await statuses(a, e)).toEqual(["applied"]);
    expect(await linesOf(e.payload.id)).toEqual([["612512", 25_000n, 0n, null], ["5161", 0n, 25_000n, box]]);
    const overview = await treasuryOverview(a, "2026-04");
    if (!overview.ok) throw new Error(overview.error);
    expect(overview.value.unassignedCentimes).toBe(0n);
    expect(overview.value.accounts.map((x) => [x.name, x.balanceCentimes - before.value.accounts.find((y) => y.id === x.id)!.balanceCentimes])).toEqual([["Banque Populaire", 0n], ["Caisse ferme", -25_000n]]);
  });

  it("shows the cash posted on no account on its own row, so the total is the forecast's start", async () => {
    const e = expense({ day: "2026-04-02", amountCentimes: "25000", treasuryId: null }); // b has no cash box: on no account
    expect(await statuses(b, e)).toEqual(["applied"]);
    expect(await linesOf(e.payload.id)).toEqual([["612512", 25_000n, 0n, null], ["5161", 0n, 25_000n, null]]);
    const overview = await treasuryOverview(b, "2026-04");
    const forecast = await cashForecast(b);
    if (!overview.ok || !forecast.ok) throw new Error("forbidden");
    expect(overview.value.unassignedCentimes).toBe(-25_000n);
    expect(overview.value.accounts).toEqual([]);
    expect(forecast.value.startCentimes).toBe(-25_000n);
  });

  // In May: the earlier tests' months stay as they assert them.
  const balances = async () => {
    const overview = await treasuryOverview(a, "2026-05");
    if (!overview.ok) throw new Error(overview.error);
    return Object.fromEntries(overview.value.accounts.map((x) => [x.name, x.balanceCentimes]));
  };

  it("draws cash from the bank through 5115, BQ then CA (FN6, T137)", async () => {
    const before = await balances();
    const t = m("finance.recordTransfer", { id: uuidv7(), day: "2026-05-02", amountCentimes: "30000", fromId: bank, toId: box });
    expect(await statuses(a, t)).toEqual(["applied"]);
    expect(await linesOf(t.payload.id)).toEqual([["5115", 30_000n, 0n, null], ["5141", 0n, 30_000n, bank], ["5161", 30_000n, 0n, box], ["5115", 0n, 30_000n, null]]);
    expect((await db.journalEntry.findMany({ where: { sourceId: t.payload.id }, orderBy: { sourceVersion: "asc" } })).map((e) => [e.journal, e.label])).toEqual([["BQ", "Virement de fonds"], ["CA", "Virement de fonds"]]);
    expect(await balances()).toEqual({ "Banque Populaire": before["Banque Populaire"] - 30_000n, "Caisse ferme": before["Caisse ferme"] + 30_000n });
  });

  it("records a transfer from /treasury's form as the mutation does, and lists it (T137)", async () => {
    const transfer = (over: object = {}) => ({ id: uuidv7(), day: "2026-05-04", amountCentimes: "20000", fromId: box, toId: bank, ...over });
    const before = await balances();
    const t = transfer();
    expect(await recordTransferOnline(a, t)).toEqual({ ok: true, value: undefined });
    expect(await linesOf(t.id)).toEqual([["5115", 20_000n, 0n, null], ["5161", 0n, 20_000n, box], ["5141", 20_000n, 0n, bank], ["5115", 0n, 20_000n, null]]);
    expect(await balances()).toEqual({ "Banque Populaire": before["Banque Populaire"] + 20_000n, "Caisse ferme": before["Caisse ferme"] - 20_000n });
    const audited = await db.auditEvent.findFirstOrThrow({ where: { organizationId: a.organizationId, entity: "TreasuryTransfer", entityId: t.id } });
    expect([audited.action, audited.userId, audited.mutationId, audited.after]).toEqual(["create", a.userId, null, t]);
    expect((await pull(a, 0, registry)).changes.some((c) => c.entity === "transfer" && c.id === t.id)).toBe(true); // the phones get it too
    const overview = await treasuryOverview(a, "2026-03"); // any month: the latest transfers, newest first
    if (!overview.ok) throw new Error(overview.error);
    expect(overview.value.transfers[0]).toEqual({ id: t.id, day: "2026-05-04", fromId: box, toId: bank, amountCentimes: 20_000n });
    expect(overview.value.transfers.map((x) => x.day)).toEqual(["2026-05-04", "2026-05-02", "2026-03-11"]);

    // Refused, nothing written: the same id again, another organisation's account, one account twice, nothing to move,
    // a day after tomorrow, a worker, the accountant (SPEC-m5 PA5: reads, records nothing).
    const written = () => Promise.all([db.treasuryTransfer.count(), db.journalEntry.count(), db.auditEvent.count()]);
    const counts = await written();
    expect(await recordTransferOnline(a, t)).toEqual({ ok: false, error: "ALREADY_EXISTS" });
    expect(await recordTransferOnline(b, transfer())).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await recordTransferOnline(a, transfer({ toId: box }))).toEqual({ ok: false, error: "TRANSFER_SAME_ACCOUNT" }); // T148: says what is wrong
    expect(await recordTransferOnline(a, transfer({ amountCentimes: "0" }))).toEqual({ ok: false, error: "INVALID_INPUT" });
    expect(await recordTransferOnline(a, transfer({ amountCentimes: "-100" }))).toEqual({ ok: false, error: "INVALID_INPUT" });
    expect(await recordTransferOnline(a, transfer(), fixedClock("2026-05-02T10:00:00Z"))).toEqual({ ok: false, error: "DAY_IN_FUTURE" });
    expect(await recordTransferOnline({ ...a, role: "worker" }, transfer())).toEqual({ ok: false, error: "FORBIDDEN" });
    expect(await recordTransferOnline({ ...a, role: "accountant" }, transfer())).toEqual({ ok: false, error: "FORBIDDEN" });
    expect(await written()).toEqual(counts);
    expect(await treasuryOverview({ ...a, role: "worker" }, "2026-05")).toEqual({ ok: false, error: "FORBIDDEN" }); // nor the list
  });

  it("refuses an expense whose VAT is its whole amount, and keeps no transfer whose posting is refused after it was written (T141)", async () => {
    const c = await tenant("+212600000003");
    const [cBox, cBank] = [uuidv7(), uuidv7()];
    expect(await changeAccountingChoices(c, (await listLegalEntities(c))[0].id, { books: "ledger", pcaOverlay: null, fiscalYearStartMonth: 1, vatRegistered: true })).toMatchObject({ ok: true });
    expect(await statuses(c, m("finance.createTreasuryAccount", { id: cBox, kind: "cash", name: "Caisse" }), m("finance.createTreasuryAccount", { id: cBank, kind: "bank", name: "Banque" }))).toEqual(["applied", "applied"]);
    const kept = expense({ treasuryId: cBox, vatCentimes: "20000" });
    expect(await statuses(c, kept)).toEqual(["applied"]);
    const org = { organizationId: c.organizationId };
    const written = () => Promise.all([db.expense.count({ where: org }), db.treasuryTransfer.count({ where: org }), db.journalEntry.count({ where: org }), db.auditEvent.count({ where: org }), db.change.count({ where: org })]);
    const counts = await written();

    // VAT as large as the amount leaves a charge of 0: refused on record and on correction, before anything is written.
    const e = expense({ treasuryId: cBox, vatCentimes: "120000" });
    expect(await statuses(c, e)).toEqual(["errors.VAT_MORE_THAN_AMOUNT"]);
    expect(await statuses(c, { ...e, id: uuidv7() })).toEqual(["errors.VAT_MORE_THAN_AMOUNT"]); // sent again: no expense left behind to say ALREADY_EXISTS
    expect(await statuses(c, m("finance.correctExpense", { ...kept.payload, vatCentimes: "120000" }))).toEqual(["errors.VAT_MORE_THAN_AMOUNT"]);
    // No legal entity to post into (a state the app never makes): the transfer is refused after its row was written.
    await db.legalEntity.deleteMany({ where: org });
    expect(await statuses(c, m("finance.recordTransfer", { id: uuidv7(), day: "2026-03-11", amountCentimes: "50000", fromId: cBox, toId: cBank }))).toEqual(["errors.NOT_FOUND"]);
    expect(await written()).toEqual(counts);
  });
});
