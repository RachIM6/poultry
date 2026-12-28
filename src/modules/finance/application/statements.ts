import { db } from "@/lib/db";
import { systemClock, type Clock } from "@/lib/kernel/clock";
import { farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { legalIds, listLegalEntities, type LegalIds, type LegalForm } from "@/modules/farm-registry";
import { catchUpBooks } from "@/modules/finance/application/posting";
import { trialBalance } from "@/modules/finance/domain/books";
import { countDay, countYearOf } from "@/modules/finance/domain/count";
import { fiscalYearOf, type Line } from "@/modules/finance/domain/entry";
import { aboveSimplifiedLimit, eticTables, officialBilan, officialCpc, officialEsg, tfMasses } from "@/modules/finance/domain/official-statements";
import { yearClose } from "@/modules/finance/infrastructure/ledger";

// SPEC-finance FC8 (T116, T134): the official statements of a fiscal year, in the simplified or the normal model, from the posted lines.

const date = (day: string) => new Date(`${day}T00:00:00Z`);
const fiscalYear = (year: number, startMonth: number) => fiscalYearOf(countDay(year, startMonth), startMonth);
const yearIn = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;

/** The year's lines, the à-nouveaux (FN3's `opening:` source) apart: the ETIC's opening column. */
async function linesOf(ctx: TenantContext, legalEntityId: string, from: FarmDay, to: FarmDay) {
  const entries = await db.journalEntry.findMany({
    where: { organizationId: ctx.organizationId, legalEntityId, day: { gte: date(from), lte: date(to) } },
    include: { lines: true },
  });
  const opening: Line[] = [];
  const movements: Line[] = [];
  for (const e of entries)
    for (const l of e.lines) (e.sourceModule === "finance" && e.sourceId?.startsWith("opening:") ? opening : movements).push({ account: l.account, debit: l.debitCentimes, credit: l.creditCentimes });
  return { count: entries.length, opening, movements };
}

const statementsOf = (lines: readonly Line[], pca: boolean, normal: boolean) => {
  const rows = trialBalance(lines).rows;
  return { bilan: officialBilan(rows, pca, normal), cpc: officialCpc(rows, pca, normal), esg: normal ? officialEsg(rows, pca) : null };
};

export type OfficialStatements =
  | { books: "cash_book"; year: number }
  | ({
      books: "ledger";
      year: number;
      from: FarmDay;
      to: FarmDay;
      pca: boolean; // the PCA variant (overlay on)
      closedOn: FarmDay | null; // FCX6: "Projet" until then
      aboveLimit: boolean; // revenue over the simplified model's limit (FQ22): the normal model applies
      normal: boolean; // T134: the normal model shown (above the limit, or asked for under it, PCA p. 18)
      previous: ReturnType<typeof statementsOf> | null; // N-1, when it has entries, in the same model
      tf: ReturnType<typeof tfMasses> | null; // the normal model's synthèse des masses, when N-1 has entries
      etic: ReturnType<typeof eticTables>;
      entity: { name: string; form: LegalForm; ids: LegalIds | null }; // the header: who the statements are of (F-Profile)
    } & ReturnType<typeof statementsOf>);

/**
 * FC8: the bilan, CPC and computable ETIC tables of the fiscal year ending in `year` (the current one by default), with
 * N-1. A `cash_book` entity has none (FCX4). Owner, manager and the accountant read (FCX1). T134: the normal model (with
 * its ESG and the TF's synthèse des masses) strictly above the simplified model's limit, or under it when `normalAsked`.
 */
export async function officialStatements(ctx: TenantContext, year: number | null, clock: Clock = systemClock, normalAsked = false): Promise<Result<OfficialStatements, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND">> {
  if (!can(ctx, "money.read")) return fail("FORBIDDEN");
  await catchUpBooks(ctx); // §9
  const [entity] = await listLegalEntities(ctx); // ponytail: one legal entity per organisation in M1
  if (!entity) return fail("NOT_FOUND");
  const y = year ?? countYearOf(farmDayOf(clock.now()), entity.fiscalYearStartMonth);
  if (!yearIn(y)) return fail("INVALID_INPUT");
  if (entity.accountingProfile.books !== "ledger") return ok({ books: "cash_book", year: y });
  const pca = entity.accountingProfile.overlays.includes("pca");
  const { from, to } = fiscalYear(y, entity.fiscalYearStartMonth);
  const previousYear = fiscalYear(y - 1, entity.fiscalYearStartMonth);
  const [current, before, closed, ids] = await Promise.all([
    linesOf(ctx, entity.id, from, to),
    linesOf(ctx, entity.id, previousYear.from, previousYear.to),
    yearClose(db, ctx, entity.id, to),
    legalIds(ctx),
  ]);
  const lines = [...current.opening, ...current.movements];
  const revenue = officialCpc(trialBalance(lines).rows, pca).results.find((r) => r.key === "chiffreAffaires")?.amount ?? 0n;
  const aboveLimit = aboveSimplifiedLimit(revenue);
  const normal = aboveLimit || normalAsked;
  const statements = statementsOf(lines, pca, normal);
  const previous = before.count > 0 ? statementsOf([...before.opening, ...before.movements], pca, normal) : null;
  return ok({
    books: "ledger",
    year: y,
    from,
    to,
    pca,
    closedOn: closed && farmDayOf(closed.closedAt),
    aboveLimit,
    normal,
    ...statements,
    previous,
    tf: normal && previous ? tfMasses(statements.bilan, previous.bilan) : null,
    etic: eticTables(trialBalance(current.opening).rows, trialBalance(current.movements).rows, pca),
    entity: { name: entity.name, form: entity.form, ids },
  });
}
