import { audit } from "@/lib/audit";
import { db, type Tx } from "@/lib/db";
import { systemClock, type Clock } from "@/lib/kernel/clock";
import { daysBetween, latestRecordableDay, type FarmDay } from "@/lib/kernel/farm-day";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { facts } from "@/modules/finance/application/assets";
import type { PostError } from "@/modules/finance/application/ledger";
import { post } from "@/modules/finance/application/loans";
import type { AssetCategory } from "@/modules/finance/domain/assets";
import type { Posting } from "@/modules/finance/domain/posting";
import {
  checkSubsidy,
  clearingPosting,
  disposalPosting,
  disposalRelease,
  fullyReleased,
  grantPosting,
  receiptPosting,
  releaseSchedule,
  SUBSIDY_RECEIVABLE,
  yearEndRelease,
  type ReleaseYear,
  type Subsidy as Facts,
  type SubsidyError,
} from "@/modules/finance/domain/subsidies";
import { sourceAlreadyPosted } from "@/modules/finance/infrastructure/ledger";
import { SubsidyInput, SubsidyReceipt } from "@/modules/finance/schema";
import type { LegalEntityDto } from "@/modules/farm-registry";
import type { FixedAsset, Subsidy, SubsidyAsset } from "@/generated/prisma/client";

// SPEC-finance FC2 (T106): investment subsidies, on "Emprunts et subventions" with the loans.

export type SubsidyWriteError = SubsidyError | PostError | "DAY_IN_FUTURE" | "RECEIPT_BEFORE_GRANT" | "SUBSIDY_ALREADY_RECEIVED";

const date = (day: string) => new Date(`${day}T00:00:00Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10) as FarmDay;
const inFuture = (day: string, clock: Clock) => daysBetween(day as FarmDay, latestRecordableDay(clock)) < 0;
const receiptSource = (id: string) => `subsidy:${id}:receipt`;
const grantSource = (id: string) => `subsidy:${id}:grant`;
const clearingSource = (id: string) => `subsidy:${id}:clearing`;
const disposalSource = (id: string, assetId: string) => `subsidy:${id}:disposal:${assetId}`;
const financed = (a: FixedAsset) => ({ ...facts(a), category: a.category as AssetCategory });
const factsOf = (s: Subsidy & { assets: (SubsidyAsset & { asset: FixedAsset })[] }): Facts => ({
  amount: s.amountCentimes,
  receivedOn: dayOf(s.grantedOn), // FQ17 (T122): 1311 is credited on the grant day, the release starts that year
  inalienableYears: s.inalienableYears,
  assets: s.assets.map((x) => ({ ...financed(x.asset), releasedAtDisposal: x.disposalReleaseCentimes ?? undefined })),
});

/**
 * FC2, FQ17: the owner records a subsidy with its grant day and, once received, its receipt day, the bank account it is
 * paid into, and the register's assets it finances (land included, with the years the contract makes it inalienable, if
 * any; refused on no asset). Received the day granted: D 5141 / C 1311 on that day (source `subsidy:<id>:receipt`), for
 * a `cash_book` entity too: the money comes in on its bank account (as a loan's, T105). Granted earlier (T122, the
 * accountant's opinion of 2026-12-16): D 34511 / C 1311 on the grant day (`subsidy:<id>:grant`), then D 5141 / C 34511
 * when received (here or `receiveSubsidy`); a `cash_book` entity posts only the receipt, D 5141 / C 1311 (no balance
 * sheet). The id comes from the form: the same form twice records one subsidy.
 */
export async function createSubsidy(ctx: TenantContext, input: unknown, clock: Clock = systemClock): Promise<Result<void, SubsidyWriteError>> {
  if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
  const parsed = SubsidyInput.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT");
  const s = parsed.data;
  const grantedOn = (s.grantedOn ?? s.receivedOn) as FarmDay;
  const receivedOn = s.receivedOn as FarmDay | null;
  if (inFuture(grantedOn, clock) || (receivedOn && inFuture(receivedOn, clock))) return fail("DAY_IN_FUTURE");
  if (receivedOn && receivedOn < grantedOn) return fail("RECEIPT_BEFORE_GRANT");
  const [entity] = await listLegalEntities(ctx); // ponytail: one legal entity per organisation in M1 (onboarding)
  if (!entity) return fail("NOT_FOUND");
  const org = { organizationId: ctx.organizationId };
  const refused: { result?: Result<void, SubsidyWriteError> } = {}; // a refused receipt rolls the grant entry back
  try {
    return await db.$transaction(async (tx): Promise<Result<void, SubsidyWriteError>> => {
      const prior = await tx.subsidy.findUnique({ where: { id: s.id }, select: { organizationId: true } });
      if (prior) return prior.organizationId === ctx.organizationId ? ok(undefined) : fail("ALREADY_EXISTS"); // a retry
      const bank = await tx.treasuryAccount.findFirst({ where: { id: s.treasuryId, ...org }, select: { kind: true } });
      if (!bank) return fail("NOT_FOUND");
      if (bank.kind !== "bank") return fail("INVALID_INPUT"); // FC2: received on a bank account (5141)
      const assets = await tx.fixedAsset.findMany({ where: { id: { in: s.assetIds }, ...org, legalEntityId: entity.id } });
      if (assets.length !== s.assetIds.length) return fail("NOT_FOUND");
      const checked = checkSubsidy(assets.map(financed));
      if (!checked.ok) return checked;
      const amount = BigInt(s.amountCentimes);
      const ledger = entity.accountingProfile.books === "ledger";
      if (receivedOn !== grantedOn && ledger) {
        const granted = await post(tx, ctx, entity, grantSource(s.id), grantedOn, grantPosting(s.label, amount));
        if (!granted.ok) return granted; // nothing written yet
      }
      if (receivedOn) {
        const from = receivedOn !== grantedOn && ledger ? SUBSIDY_RECEIVABLE : undefined;
        const posted = await post(tx, ctx, entity, receiptSource(s.id), receivedOn, receiptPosting(s.label, amount, s.treasuryId, from));
        if (!posted.ok) {
          refused.result = posted;
          throw refused;
        }
      }
      await tx.subsidy.create({
        data: {
          id: s.id,
          ...org,
          legalEntityId: entity.id,
          label: s.label,
          grantor: s.grantor,
          amountCentimes: amount,
          grantedOn: date(grantedOn),
          receivedOn: receivedOn && date(receivedOn),
          treasuryId: s.treasuryId,
          inalienableYears: s.inalienableYears,
          createdBy: ctx.userId,
          assets: { create: s.assetIds.map((assetId) => ({ assetId, ...org })) },
        },
      });
      await audit(tx, ctx, { entity: "Subsidy", entityId: s.id, action: "create", after: s });
      return ok(undefined);
    });
  } catch (e) {
    if (e === refused && refused.result) return refused.result;
    throw e;
  }
}

/**
 * FQ17 (T122): a granted subsidy is received, on its day (on or after the grant day), on the bank account recorded with
 * it: D 5141 / C 34511, `BQ` (a `cash_book` entity: D 5141 / C 1311). The same day again records nothing.
 */
export async function receiveSubsidy(ctx: TenantContext, input: unknown, clock: Clock = systemClock): Promise<Result<void, SubsidyWriteError>> {
  if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
  const parsed = SubsidyReceipt.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT");
  const day = parsed.data.day as FarmDay;
  if (inFuture(day, clock)) return fail("DAY_IN_FUTURE");
  const [entity] = await listLegalEntities(ctx);
  if (!entity) return fail("NOT_FOUND");
  return db.$transaction(async (tx): Promise<Result<void, SubsidyWriteError>> => {
    await tx.$executeRaw`SELECT 1 FROM "Subsidy" WHERE id = ${parsed.data.subsidyId}::uuid AND "organizationId" = ${ctx.organizationId}::uuid FOR UPDATE`;
    const row = await tx.subsidy.findFirst({ where: { id: parsed.data.subsidyId, organizationId: ctx.organizationId, legalEntityId: entity.id } });
    if (!row) return fail("NOT_FOUND");
    if (row.receivedOn) return dayOf(row.receivedOn) === day ? ok(undefined) : fail("SUBSIDY_ALREADY_RECEIVED"); // a retry
    if (day < dayOf(row.grantedOn)) return fail("RECEIPT_BEFORE_GRANT");
    const from = entity.accountingProfile.books === "ledger" ? SUBSIDY_RECEIVABLE : undefined;
    const posted = await post(tx, ctx, entity, receiptSource(row.id), day, receiptPosting(row.label, row.amountCentimes, row.treasuryId, from));
    if (!posted.ok) return posted;
    await tx.subsidy.update({ where: { id: row.id }, data: { receivedOn: date(day) } });
    await audit(tx, ctx, { entity: "Subsidy", entityId: row.id, action: "receive", after: { day } });
    return ok(undefined);
  });
}

const withAssets = { assets: { include: { asset: true } } } as const;

/** FC2, FCX4: the close run's subsidy kind for the fiscal year, D 1319 / C 7577, in the rule's accounts (T106). */
export async function closeSubsidies(tx: Tx, ctx: TenantContext, legalEntityId: string, year: { from: FarmDay; to: FarmDay }, fiscalYearStartMonth: number): Promise<Posting | null> {
  const rows = await tx.subsidy.findMany({ where: { organizationId: ctx.organizationId, legalEntityId }, include: withAssets });
  return yearEndRelease(rows.map(factsOf), year, fiscalYearStartMonth);
}

/** FQ17 (T122): the subsidies released in full by the end of `year` and not cleared yet (their clearing entry is due). */
export async function subsidiesToClear(tx: Tx, ctx: TenantContext, legalEntityId: string, year: { to: FarmDay }, fiscalYearStartMonth: number) {
  const rows = await tx.subsidy.findMany({ where: { organizationId: ctx.organizationId, legalEntityId }, include: withAssets });
  const cleared = new Set(
    (await tx.journalEntry.findMany({ where: { organizationId: ctx.organizationId, sourceModule: "finance", sourceId: { in: rows.map((r) => clearingSource(r.id)) } }, select: { sourceId: true } })).map((e) => e.sourceId),
  );
  return rows.filter((r) => !cleared.has(clearingSource(r.id)) && fullyReleased(factsOf(r), year.to, fiscalYearStartMonth));
}

/**
 * FQ17 (the accountant's opinion of 2026-12-16; PCA p. 75): the close run clears each subsidy released in full by the
 * fiscal year's end, D 1311 / C 1319 for its amount on that day, source `subsidy:<id>:clearing`, once, a subsidy
 * released in full before T122 included. Returns the entries posted.
 */
export async function clearSubsidies(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, year: { to: FarmDay }): Promise<number> {
  const due = await subsidiesToClear(tx, ctx, entity.id, year, entity.fiscalYearStartMonth);
  for (const r of due) {
    const posted = await post(tx, ctx, entity, clearingSource(r.id), year.to, clearingPosting(r.label, r.amountCentimes));
    if (!posted.ok) throw new Error(`${clearingSource(r.id)}: ${posted.error}`); // the run checked the period: a rule bug
  }
  return due.length;
}

/**
 * FQ28 (the accountant's opinion of 2026-12-16), in the disposal's transaction, before the asset is marked disposed of:
 * for each subsidy financing it, credited to 1311 on or before `day`, D 1319 / C 7577 on that day for its share not yet
 * released (source `subsidy:<id>:disposal:<asset>`, the amount kept so the close run leaves it out), then the clearing
 * when the subsidy is now released in full. A `cash_book` entity: nothing (no release, FCX4).
 */
export async function releaseOnDisposal(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, assetId: string, day: FarmDay): Promise<Result<void, PostError>> {
  if (entity.accountingProfile.books !== "ledger") return ok(undefined);
  const rows = await tx.subsidy.findMany({ where: { organizationId: ctx.organizationId, legalEntityId: entity.id, grantedOn: { lte: date(day) }, assets: { some: { assetId } } }, include: withAssets });
  for (const r of rows) {
    const index = r.assets.findIndex((x) => x.assetId === assetId);
    const { release, whole } = disposalRelease(factsOf(r), index, day, entity.fiscalYearStartMonth);
    if (release !== 0n) {
      const posted = await post(tx, ctx, entity, disposalSource(r.id, assetId), day, disposalPosting(r.label, release));
      if (!posted.ok) return posted;
    }
    await tx.subsidyAsset.update({ where: { subsidyId_assetId: { subsidyId: r.id, assetId } }, data: { disposalReleaseCentimes: release } });
    if (whole && !(await sourceAlreadyPosted(tx, ctx, { module: "finance", id: clearingSource(r.id), version: 1 }))) {
      const cleared = await post(tx, ctx, entity, clearingSource(r.id), day, clearingPosting(r.label, r.amountCentimes));
      if (!cleared.ok) return cleared;
    }
  }
  return ok(undefined);
}

export type SubsidyView = { id: string; label: string; grantor: string; amount: bigint; grantedOn: FarmDay; receivedOn: FarmDay | null; bank: string; inalienableYears: number | null; assets: string[]; years: ReleaseYear[] };
/** `assets`: the register's assets still in service, for the form (land included, FQ17). */
export type SubsidyRegister = { subsidies: SubsidyView[]; assets: { id: string; label: string }[] };

/** FC2 "Emprunts et subventions": each subsidy with its release by year. A read: the accountant too. */
export async function subsidyRegister(ctx: TenantContext): Promise<Result<SubsidyRegister, "FORBIDDEN" | "NOT_FOUND">> {
  if (!can(ctx, "money.read")) return fail("FORBIDDEN"); // workers never see money (FX2)
  const [entity] = await listLegalEntities(ctx);
  if (!entity) return fail("NOT_FOUND");
  const where = { organizationId: ctx.organizationId, legalEntityId: entity.id };
  const [rows, assets, banks] = await Promise.all([
    db.subsidy.findMany({ where, include: withAssets, orderBy: [{ grantedOn: "asc" }, { label: "asc" }] }),
    db.fixedAsset.findMany({ where: { ...where, disposedOn: null }, select: { id: true, label: true }, orderBy: { label: "asc" } }),
    db.treasuryAccount.findMany({ where: { organizationId: ctx.organizationId, kind: "bank" }, select: { id: true, name: true } }),
  ]);
  const names = new Map(banks.map((b) => [b.id, b.name]));
  return ok({
    subsidies: rows.map((s) => ({
      id: s.id,
      label: s.label,
      grantor: s.grantor,
      amount: s.amountCentimes,
      grantedOn: dayOf(s.grantedOn),
      receivedOn: s.receivedOn && dayOf(s.receivedOn),
      bank: names.get(s.treasuryId) ?? "—",
      inalienableYears: s.inalienableYears,
      assets: s.assets.map((x) => x.asset.label),
      years: releaseSchedule(factsOf(s), entity.fiscalYearStartMonth),
    })),
    assets,
  });
}
