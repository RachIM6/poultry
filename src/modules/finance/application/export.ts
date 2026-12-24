import { db } from "@/lib/db";
import { farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { toCsv } from "@/lib/kernel/sheet";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { toXlsx } from "@/lib/xlsx";
import { zip } from "@/lib/zip";
import { readFile, sizeOfFiles } from "@/modules/documents";
import { listLegalEntities } from "@/modules/farm-registry";
import { readBooks } from "@/modules/finance/application/books";
import { catchUpBooks } from "@/modules/finance/application/posting";
import { entryTagsBetween } from "@/modules/finance/application/tags";
import { monthPeriod } from "@/modules/finance/domain/batch";
import { OPENING_PREFIX } from "@/modules/finance/domain/close";
import { fiscalYearOf } from "@/modules/finance/domain/entry";
import { exportSheets, receiptName } from "@/modules/finance/domain/export";
import { fecFileName, toFec, toYearFec } from "@/modules/finance/domain/fec";
import { ledgerAccounts } from "@/modules/finance/infrastructure/ledger";

/**
 * The most receipt bytes one export reads and deflates in memory. Past it the receipts stay out of the zip, and a text
 * file lists them instead: the books themselves still go to the accountant.
 */
// ponytail: a whole-month zip built in memory; stream it if farms often pass this cap.
export const MAX_EXPORT_RECEIPT_BYTES = 50 * 1024 * 1024;

/**
 * FN18: a month of books for the accountant, as one .zip: one CSV per sheet, the same sheets in one .xlsx, and the
 * month's expense receipts in `pieces/`, each named after its entry's day and id (the "Pièce" column).
 * Owners, managers and the accountant partner (`money.read`), like /books.
 */
export async function exportBooks(ctx: TenantContext, month: string): Promise<Result<{ file: string; zip: Buffer }, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND">> {
  const books = await readBooks(ctx, month);
  if (!books.ok) return books;
  const sheets = exportSheets(books.value);
  return ok({
    file: `comptabilite-${month}.zip`,
    zip: zip([...sheets.map((s) => ({ name: `${s.file}-${month}.csv`, data: toCsv(s) })), { name: `livres-${month}.xlsx`, data: toXlsx(sheets) }, ...(await receipts(ctx, month))]),
  });
}

/**
 * FC10: the month's entries in the FEC layout of article A47 A-1 LPF, a checking file the accountant can import into
 * Sage 100 or EBP each month; the FEC itself is the fiscal year's (`exportYearFec`, FQ10). `ledger` entities only (a
 * cash book has no journals). In the order the entries were posted (VII 1°).
 */
export async function exportFec(ctx: TenantContext, month: string): Promise<Result<{ file: string; data: Buffer }, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND">> {
  const books = await readBooks(ctx, month);
  if (!books.ok) return books;
  if (!books.value.journals) return fail("NOT_FOUND");
  const entries = new Map(books.value.journals.flatMap((j) => j.entries.map((e) => [e.id, { ...e, journal: j.journal }] as const)));
  const posted = await db.journalEntry.findMany({
    where: { organizationId: ctx.organizationId, id: { in: [...entries.keys()] } },
    select: { id: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const fec = toFec(posted.map((p) => ({ ...entries.get(p.id)!, validated: farmDayOf(p.createdAt) })), books.value.labels, books.value.tags);
  return ok({ file: `ecritures-${month}.txt`, data: Buffer.from(fec, "utf8") }); // not FEC<day>: December's would be the year's FEC's name
}

/**
 * FC10, FQ10 (T123): the FEC of CNC avis n° 24 for the fiscal year that holds `month`: every journal, every entry of
 * the year with its à-nouveaux, numbered 1, 2, 3… in chronological order (`toYearFec`). A year still open gives the
 * file as it stands (the screen says so). `ledger` entities only; owners, managers and the accountant (`money.read`).
 */
// ponytail: the whole year in memory, as readBooks' general ledger already loads it for December; tens of thousands
// of lines at most for a farm. Stream it with a cursor if an entity ever posts far more.
export async function exportYearFec(ctx: TenantContext, month: string): Promise<Result<{ file: string; data: Buffer }, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND">> {
  if (!can(ctx, "money.read")) return fail("FORBIDDEN");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail("INVALID_INPUT");
  await catchUpBooks(ctx); // the books as of now, as readBooks
  const [entity] = await listLegalEntities(ctx); // ponytail: one legal entity per organisation in M1
  if (!entity || entity.accountingProfile.books !== "ledger") return fail("NOT_FOUND");
  const year = fiscalYearOf(monthPeriod(month).from as FarmDay, entity.fiscalYearStartMonth);
  const org = { organizationId: ctx.organizationId };
  const rows = await db.journalEntry.findMany({
    where: { ...org, legalEntityId: entity.id, day: { gte: new Date(`${year.from}T00:00:00Z`), lte: new Date(`${year.to}T00:00:00Z`) } },
    include: { lines: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], // the posting order, as the month's file; toYearFec sorts by day
  });
  const pieces = new Map((await db.manualEntry.findMany({ where: { ...org, id: { in: rows.map((e) => e.id) } }, select: { id: true, piece: true } })).map((m) => [m.id, m.piece]));
  // the opening entries (FCX5): the à-nouveaux, the close entries' reversals, then the FN7 cancellations of either
  const opening = new Set(rows.filter((e) => e.sourceModule === "finance" && (e.sourceId?.startsWith(OPENING_PREFIX) || e.sourceId?.startsWith("reversal:close:"))).map((e) => e.id));
  const entries = rows.map((e) => ({
    id: e.id,
    day: e.day.toISOString().slice(0, 10),
    journal: e.journal,
    label: e.label,
    lines: e.lines.map((l) => ({ account: l.account, debit: l.debitCentimes, credit: l.creditCentimes })),
    piece: pieces.get(e.id),
    validated: farmDayOf(e.createdAt),
    opening: opening.has(e.id) || (e.reversesId != null && opening.has(e.reversesId)),
  }));
  const labels = Object.fromEntries((await ledgerAccounts(db)).map((a) => [a.number, a.label]));
  const fec = toYearFec(entries, labels, await entryTagsBetween(ctx, year));
  return ok({ file: fecFileName(year.to), data: Buffer.from(fec, "utf8") });
}

/** The receipts of the expenses whose entry falls in the month (an expense of a locked month is posted in the next open one). */
async function receipts(ctx: TenantContext, month: string) {
  const org = { organizationId: ctx.organizationId };
  // shortcut: reads every receipted expense id of the organisation, then keeps the month's entries; filter by day once
  // a farm has thousands (a locked month moves the entry, so the expense's own day isn't enough).
  const expenses =await db.expense.findMany({ where: { ...org, receiptFileId: { not: null } }, select: { id: true, receiptFileId: true } });
  if (expenses.length === 0) return [];
  const [y, m] = month.split("-").map(Number);
  const entries = await db.journalEntry.findMany({
    where: { ...org, sourceModule: "finance", sourceId: { in: expenses.map((e) => e.id) }, reversesId: null, day: { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) } },
    select: { id: true, day: true, sourceId: true },
  });
  const fileOf = new Map(expenses.map((e) => [e.id, e.receiptFileId!]));
  const size = await sizeOfFiles(ctx, entries.map((e) => fileOf.get(e.sourceId!)!));
  if (size > MAX_EXPORT_RECEIPT_BYTES) return [{ name: "pieces/pieces-non-incluses.txt", data: receiptsLeftOut(size, entries) }];
  const files = [];
  for (const e of entries) {
    const file = await readFile(ctx, fileOf.get(e.sourceId!)!);
    if (file.ok) files.push({ name: receiptName(e.day.toISOString().slice(0, 10), e.id, file.value.contentType), data: file.value.bytes });
  }
  return files;
}

const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));
const receiptsLeftOut = (size: number, entries: { id: string; day: Date }[]) =>
  [
    `Les pièces justificatives de ce mois pèsent ${megabytes(size)} Mo, plus que les ${megabytes(MAX_EXPORT_RECEIPT_BYTES)} Mo d'un export.`,
    "Elles ne sont pas dans ce fichier : chacune se télécharge depuis la trésorerie de l'application.",
    "",
    "Jour        Pièce",
    ...entries.map((e) => `${e.day.toISOString().slice(0, 10)}  ${e.id}`).sort(),
    "",
  ].join("\n");
