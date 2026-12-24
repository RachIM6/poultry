import { db } from "@/lib/db";
import { systemClock, type Clock } from "@/lib/kernel/clock";
import { addFarmDays, daysBetween, farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { listLegalEntities } from "@/modules/farm-registry";
import { batchesForFinance } from "@/modules/flock";
import { notify } from "@/modules/notifications";
import { salesByBatch } from "@/modules/sales";
import { listBudgets, type SavedBudget } from "@/modules/finance/application/budget";
import { budgetOf } from "@/modules/finance/domain/budget";
import { fiscalYearOf } from "@/modules/finance/domain/entry";
import { plannedBetween } from "@/modules/finance/domain/planned-sales";
import { exemptionStatus, thresholdOn, thresholdUsage, type Threshold } from "@/modules/finance/domain/threshold";

export type ThresholdTracker = {
  threshold: Threshold;
  fiscalYear: { from: string; to: string };
  bookedCentimes: bigint;
  plannedCentimes: bigint;
  plannedInFull: boolean; // a budget whose sales can't be dated counts in full (§9 FQ32)
  usage: ReturnType<typeof thresholdUsage>;
  // FQ5: this year's status from its realised sales; exemptFrom: the first day of the fiscal year it can be exempt from
  status: ReturnType<typeof exemptionStatus> & { exemptFrom: string };
  // the last 3 fiscal years, newest first; complete: the books cover the whole year
  history: { from: string; to: string; bookedCentimes: bigint; over: boolean; complete: boolean }[];
};

/** Agricultural sales booked over [from, to]: the 712x lines (credit − debit) of the entity's ledger. */
async function bookedSales(ctx: TenantContext, legalEntityId: string, from: string, to: string): Promise<bigint> {
  const [row] = await db.$queryRaw<{ total: bigint | null }[]>`
    SELECT sum(l."creditCentimes" - l."debitCentimes")::bigint AS total
    FROM "JournalLine" l JOIN "JournalEntry" e ON e.id = l."entryId"
    WHERE e."organizationId" = ${ctx.organizationId}::uuid AND e."legalEntityId" = ${legalEntityId}::uuid
      AND l.account LIKE '712%' AND e.day BETWEEN ${from}::date AND ${to}::date`;
  return row?.total ?? 0n;
}

/** The day the entity's books start (its first entry), or null with none: an earlier year isn't in them (FQ5). */
async function booksFrom(ctx: TenantContext, legalEntityId: string): Promise<string | null> {
  const first = await db.journalEntry.findFirst({ where: { organizationId: ctx.organizationId, legalEntityId }, orderBy: { day: "asc" }, select: { day: true } });
  return first?.day.toISOString().slice(0, 10) ?? null;
}

/**
 * FN17, SPEC-finance §9 FQ32 (the accountant's opinion of 2026-12-16): what the budgets still plan to sell up to the
 * fiscal year's last day, by day from placement as the budget's weekly cash spreads it (its base batch's sales, else its
 * sale day). A batch's latest budget, while the batch is open: what it plans up to the close less what the batch has
 * sold, never below 0; nothing once it is closed (its sales are booked). A budget with no batch: what it plans within the
 * fiscal year from its planned placement day. One whose sales can't be dated (no base and no sale day, or no batch and
 * no placement day) counts in full, as before: a linked one while its batch is open, one with no batch when its
 * placement day, else its save day, is in the fiscal year; `inFull` says so.
 */
async function plannedSales(ctx: TenantContext, budgets: SavedBudget[], year: { from: string; to: string }): Promise<{ centimes: bigint; inFull: boolean }> {
  const sales = (b: SavedBudget) => budgetOf(b.inputs).plannedSalesCentimes;
  const latest = new Map<string, SavedBudget>();
  for (const b of budgets) if (b.batchId && !latest.has(b.batchId)) latest.set(b.batchId, b); // newest first
  const [sold, batches] = await Promise.all([
    latest.size > 0 ? salesByBatch(db, ctx) : new Map<string, bigint>(),
    latest.size > 0 || budgets.some((b) => b.basedOn) ? batchesForFinance(db, ctx) : [],
  ]);
  const batch = new Map(batches.map((f) => [f.id, f]));
  const days = (from: string, to: string) => daysBetween(from as FarmDay, to as FarmDay);
  /** When it plans to sell, by day since placement: its closed base batch's sales, else its sale day; null: unknown. */
  const timing = (b: SavedBudget) => {
    const base = b.basedOn ? batch.get(b.basedOn) : undefined;
    if (b.basedOn) return base?.closedOn ? { lastDay: days(base.placedOn, base.closedOn), sales: base.soldOut.map((s): [number, bigint] => [days(base.placedOn, s.day), BigInt(s.grams)]) } : null;
    return b.saleDay === null ? null : { lastDay: b.saleDay, sales: [[b.saleDay, 1n]] as [number, bigint][] };
  };
  let total = 0n;
  let inFull = false;
  for (const b of budgets.filter((x) => !x.batchId)) {
    const t = timing(b);
    const day = b.placeOn ?? b.createdAt.slice(0, 10);
    if (b.placeOn && t) total += plannedBetween(sales(b), t.sales, t.lastDay, days(b.placeOn, year.from), days(b.placeOn, year.to));
    else if (day >= year.from && day <= year.to) [total, inFull] = [total + sales(b), true];
  }
  for (const [batchId, b] of latest) {
    const f = batch.get(batchId);
    if (f?.status !== "open") continue;
    const t = timing(b);
    const left = (t ? plannedBetween(sales(b), t.sales, t.lastDay, 0, days(f.placedOn, year.to)) : sales(b)) - (sold.get(batchId) ?? 0n);
    if (left > 0n) [total, inFull] = [total + left, inFull || !t];
  }
  return { centimes: total, inFull };
}

/**
 * FN17: this fiscal year's agricultural sales booked plus those the budgets still plan before its last day
 * (`plannedSales`), against the threshold in force (configuration with a validity date, FQ5); the alert from 90 %; the
 * year's status from its booked sales and the last 3 years' (the three-year rule, `exemptionStatus`). A cooperative is
 * outside this threshold (CGI art. 7-I): `COOPERATIVE`. Owners, managers and the accountant.
 */
export async function thresholdTracker(ctx: TenantContext, clock: Clock = systemClock): Promise<Result<ThresholdTracker | null, "FORBIDDEN" | "NOT_FOUND" | "COOPERATIVE">> {
  if (!can(ctx, "money.read")) return fail("FORBIDDEN"); // a read: the accountant too (SPEC-m5 PA5)
  const [entity] = await listLegalEntities(ctx); // ponytail: one legal entity per organisation in M1
  if (!entity) return fail("NOT_FOUND");
  if (entity.form === "cooperative") return fail("COOPERATIVE");
  const today = farmDayOf(clock.now());
  const threshold = thresholdOn(today);
  if (!threshold) return ok(null); // no threshold configured for today
  const year = fiscalYearOf(today, entity.fiscalYearStartMonth);

  const years = [fiscalYearOf(addFarmDays(year.from as FarmDay, -1), entity.fiscalYearStartMonth)]; // the last 3, newest first
  while (years.length < 3) years.push(fiscalYearOf(addFarmDays(years[years.length - 1].from as FarmDay, -1), entity.fiscalYearStartMonth));
  // Independent reads, all at once on the pool
  const [planned, first, booked, ...past] = await Promise.all([
    listBudgets(ctx).then((budgets) => (budgets.ok ? plannedSales(ctx, budgets.value, year) : { centimes: 0n, inFull: false })),
    booksFrom(ctx, entity.id),
    bookedSales(ctx, entity.id, year.from, year.to),
    ...years.map((y) => bookedSales(ctx, entity.id, y.from, y.to)),
  ]);
  // ponytail: one threshold for the 3 years; a change of law inside them would need each year's own (thresholdOn)
  const history = years.map((y, i) => ({ from: y.from, to: y.to, bookedCentimes: past[i], over: past[i] >= threshold.centimes, complete: first !== null && first <= y.from }));
  const status = exemptionStatus(booked, history.map((h) => ({ centimes: h.bookedCentimes, complete: h.complete })), threshold.centimes);
  const exemptFrom = `${Number(year.from.slice(0, 4)) + status.waitYears}${year.from.slice(4)}`; // fiscal years start on the 1st of a month
  return ok({
    threshold,
    fiscalYear: year,
    bookedCentimes: booked,
    plannedCentimes: planned.centimes,
    plannedInFull: planned.inFull,
    usage: thresholdUsage(booked, planned.centimes, threshold.centimes),
    status: { ...status, exemptFrom },
    history,
  });
}

/**
 * FN17: once this fiscal year's booked and planned sales reach 90 % of the threshold, the owners and managers get one
 * notification for that year (not urgent: quiet hours hold it). Called after each posting run; the ThresholdAlert row
 * claims the year, so a second run or a racing push sends nothing. Returns whether it notified.
 */
export async function alertThresholdOnce(ctx: TenantContext, clock: Clock = systemClock): Promise<boolean> {
  const tracker = await thresholdTracker(ctx, clock);
  if (!tracker.ok || !tracker.value?.usage.alert) return false;
  const { fiscalYear, usage } = tracker.value;
  const [entity] = await listLegalEntities(ctx);
  return db.$transaction(async (tx) => {
    const claim = { organizationId: ctx.organizationId, legalEntityId: entity.id, fiscalYearFrom: new Date(`${fiscalYear.from}T00:00:00Z`) };
    if ((await tx.thresholdAlert.createMany({ data: [claim], skipDuplicates: true })).count === 0) return false;
    await notify(tx, ctx, { roles: ["owner", "manager"], templateKey: "thresholdNear", params: { percent: String(usage.percent) }, urgency: "normal" }, clock);
    return true;
  });
}
