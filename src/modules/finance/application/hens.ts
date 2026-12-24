import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db, SYNC_TX, type Tx } from "@/lib/db";
import { addFarmDays, type FarmDay } from "@/lib/kernel/farm-day";
import { parseCentimes } from "@/lib/kernel/money";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { houseAreas, legalEntityIn, listLegalEntities, type LegalEntityDto } from "@/modules/farm-registry";
import { batchesForFinance, type BatchMoneyFacts, type PlacementChange } from "@/modules/flock";
import { placedAssets } from "@/modules/finance/application/assets";
import { batchResultsIn } from "@/modules/finance/application/batch-results";
import { closePosted } from "@/modules/finance/application/count";
import { assetCost } from "@/modules/finance/domain/assets";
import { postVersion } from "@/modules/finance/application/ledger";
import { closeAction, closeSource, type CloseAction } from "@/modules/finance/domain/close";
import { countDay, countYearOf } from "@/modules/finance/domain/count";
import { chartOf, postingAccount } from "@/modules/finance/domain/chart";
import { firstOpenMonth, fiscalYearOf, monthOf } from "@/modules/finance/domain/entry";
import {
  CULL_PREFIX,
  HENS_ADULTS,
  classicYearEnd,
  cullPosting,
  cullsInClose,
  cullSource,
  productionCosts,
  flockYear,
  hensMethodOf,
  simplifiedProvision,
  simplifiedValue,
  simplifiedYearEnd,
  type HensMethod,
  type LayingFlock,
} from "@/modules/finance/domain/hens";
import { inChart, type FarmEvent, type Posting } from "@/modules/finance/domain/posting";
import { depreciationToDay, PRODUCTION_EXPENSE_CATEGORIES } from "@/modules/finance/domain/production-cost";
import { ledgerAccounts, lockedMonths, sourceIdsStartingWith, standingEntryFor, yearClose } from "@/modules/finance/infrastructure/ledger";

// SPEC-finance FC6 (T114, T115): laying hens and their pullets at the close, and at the transfer to lay. Reads flock
// through its index; writes only HensSchedule (the simplified current values go through saveYearEndValues), also typed
// for FN13 on any books (saveLayerSchedule).

const date = (day: string) => new Date(`${day}T00:00:00Z`);
type FiscalYear = { from: FarmDay; to: FarmDay };

/**
 * A layer or pullet batch at the close. Classic: a pullet batch still rearing, `entry` = its production cost
 * capitalised this year (23962, depreciation included, FQ19); a laying flock on 23711, `entry` = its value there,
 * `charge` = the year's depreciation, `lifeMonths` and `cullValue` typed by the owner. Simplified: `entry` = its entry
 * value (cost), `value` = birds counted × entry value per bird, `perBird` = the owner's current value of a bird,
 * `provision` below it. `missing`: a value the run needs.
 */
export type HensAtClose = {
  id: string;
  farmId: string;
  houseName: string;
  species: "layer" | "pullet";
  placedOn: string;
  onHand: number;
  entry: bigint;
  charge: bigint;
  lifeMonths: number | null;
  cullValue: bigint | null;
  perBird: bigint | null;
  value: bigint;
  provision: bigint;
  missing: boolean;
};
/** `method` null: not valued, nothing to post (a cash book; with the PCA off, the classic method since FQ25, T126). */
export type HensClose = { method: HensMethod | null; lines: HensAtClose[]; posting: Posting | null };

/**
 * Each batch's production cost on `day` (`productionCosts`, facts dated on or before it): the VAT recovered is the
 * placement's and the batch's expenses'. `classic` (FC6 classic, 23962; FQ19, PCA p. 34): a fixed asset's production
 * cost: FN13's costs of production categories only, as FC4, plus each pullet batch's share of the production assets'
 * depreciation from its placement to the day (`depreciationToDay`). The simplified method keeps FN13's cost.
 */
async function costsOn(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay, classic = false) {
  const categories = classic ? { category: { in: PRODUCTION_EXPENSE_CATEGORIES } } : {};
  const [rows, batches, expenses, assets, houses] = await Promise.all([
    batchResultsIn(tx, ctx, day, classic),
    batchesForFinance(tx, ctx, day),
    tx.expense.groupBy({ by: ["batchId"], where: { organizationId: ctx.organizationId, batchId: { not: null }, day: { lte: date(day) }, ...categories }, _sum: { vatCentimes: true } }),
    classic ? placedAssets(tx, ctx, entity.id) : [],
    classic ? houseAreas(tx, ctx) : [],
  ]);
  const vat = new Map(batches.map((b) => [b.id, b.chickVatCentimes]));
  for (const e of expenses) vat.set(e.batchId!, (vat.get(e.batchId!) ?? 0n) + (e._sum.vatCentimes ?? 0n));
  // a pullet batch keeps its whole cost here, before FN13 hands it to its layer batch (costs.transferred)
  const costs = productionCosts(rows.map((r) => ({ id: r.id, costCentimes: r.costCentimes - r.costs.transferred })), vat, entity.vatRegistered);
  if (!classic) return costs;
  // ponytail: past years' shares are recomputed from today's houses and assets; a fact changing a closed year (an asset
  // entered in its opening balance, a farm house added or resized) leaves the difference on 23962 at the transfer, for
  // the accountant (SPEC-finance §9 "Pullets on 23962"). Store each close's part per batch if that case shows up.
  for (const b of batches.filter((x) => x.species === "pullet")) {
    const share = depreciationToDay(assets, houses, { id: b.id, houseId: b.houseId, placedOn: b.placedOn }, (b.closedOn ?? day) as FarmDay, entity.fiscalYearStartMonth);
    costs.set(b.id, (costs.get(b.id) ?? 0n) + share);
  }
  return costs;
}

/** FC6: the layer and pullet batches of a fiscal year, and the "hens" entry the close run posts for them. */
export async function hensAtClose(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, year: FiscalYear): Promise<HensClose> {
  const method = hensMethodOf(entity.accountingProfile, entity.hensMethod);
  const batches = (await batchesForFinance(tx, ctx, year.to)).filter((b) => b.species === "layer" || b.species === "pullet");
  if (batches.length === 0) return { method, lines: [], posting: null };
  const where = { organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(year.to) };
  const [costs, counted, typed, schedules] = await Promise.all([
    costsOn(tx, ctx, entity, year.to, method === "classic"),
    tx.yearEndCount.findMany({ where: { ...where, kind: "batch" }, select: { subjectId: true, quantity: true } }),
    tx.yearEndValue.findMany({ where: { ...where, kind: "hens" }, select: { subjectId: true, valueCentimes: true } }),
    tx.hensSchedule.findMany({ where: { organizationId: ctx.organizationId, legalEntityId: entity.id } }),
  ]);
  const count = new Map(counted.map((c) => [c.subjectId, c.quantity]));
  const perBirdOf = new Map(typed.map((v) => [v.subjectId, v.valueCentimes]));
  const scheduleOf = new Map(schedules.map((s) => [s.batchId, s]));
  const none = { entry: 0n, charge: 0n, lifeMonths: null, cullValue: null, perBird: null, value: 0n, provision: 0n, missing: false };
  const lineOf = (b: (typeof batches)[number]) => ({
    id: b.id,
    farmId: b.farmId,
    houseName: b.houseName,
    species: b.species as "layer" | "pullet",
    placedOn: b.placedOn,
    onHand: b.closedOn ? 0 : (count.get(b.id) ?? b.onHand),
  });
  const open = batches.filter((b) => b.closedOn === null);

  if (method === null) return { method, lines: open.map((b) => ({ ...lineOf(b), ...none })), posting: null };

  if (method === "simplified") {
    const lines = open.map((b): HensAtClose => {
      const base = lineOf(b);
      // Hens bought: their value as posted (FN9), without the VAT a registered entity recovered, with it otherwise.
      const bought = assetCost(b.chicksCentimes, b.chickVatCentimes, entity.vatRegistered);
      const entry = b.species === "pullet" ? (costs.get(b.id) ?? 0n) : b.fromBatchId ? (costs.get(b.fromBatchId) ?? 0n) : bought;
      const value = simplifiedValue(base.species, entry, b.started, base.onHand, b.sold);
      const perBird = perBirdOf.get(b.id) ?? null;
      return { ...base, ...none, entry, value, perBird, provision: perBird === null ? 0n : simplifiedProvision(value, perBird, base.onHand), missing: value > 0n && perBird === null };
    });
    const previous = await standingEntryFor(tx, ctx, "finance", closeSource("hens", entity.id, Number(year.to.slice(0, 4)) - 1));
    return { method, lines, posting: simplifiedYearEnd(lines, previous?.lines ?? []) };
  }

  // Classic: the pullets still rearing capitalise this year's production cost (to the last year end, that close did).
  const lastYearEnd = addFarmDays(year.from, -1);
  const pullets = open.filter((b) => b.species === "pullet");
  const before = pullets.some((b) => b.placedOn <= lastYearEnd) ? await costsOn(tx, ctx, entity, lastYearEnd, true) : new Map<string, bigint>();
  const lines: HensAtClose[] = pullets.map((b) => ({ ...lineOf(b), ...none, entry: (costs.get(b.id) ?? 0n) - (b.placedOn <= lastYearEnd ? (before.get(b.id) ?? 0n) : 0n) }));
  const flocks = [];
  // The laying flocks on 23711 this year: their value there is what the purchase or the transfer posted (the books).
  const adults = (await entityChart(tx, entity)).account(HENS_ADULTS);
  for (const b of batches.filter((x) => x.species === "layer" && (x.closedOn === null || x.closedOn >= year.from))) {
    const entry = await adultsValue(tx, ctx, b.id, adults);
    if (entry === 0n) continue; // not on 23711: bought before T115 or free
    const schedule = scheduleOf.get(b.id);
    const fy = schedule && flockYear(layingFlock(b, entry, schedule), year.from, year.to);
    if (fy) flocks.push(fy);
    lines.push({ ...lineOf(b), ...none, entry, charge: fy ? fy.charge : 0n, lifeMonths: schedule?.lifeMonths ?? null, cullValue: schedule?.cullValueCentimes ?? null, missing: !schedule });
  }
  const capitalised = lines.reduce((s, l) => s + (l.species === "pullet" ? l.entry : 0n), 0n);
  return { method, lines, posting: classicYearEnd(capitalised, flocks) };
}

/**
 * A layer batch's value on 23711 (classic): what its purchase or its transfer to lay posted (the books); 0 when not there.
 * `adults`: 23711 in the entity's chart, where those entries were posted (2380 with the PCA off, FQ25).
 */
async function adultsValue(tx: Tx, ctx: TenantContext, batchId: string, adults: string | null) {
  const posted = [await standingEntryFor(tx, ctx, "flock", batchId), await standingEntryFor(tx, ctx, "flock", `lay:${batchId}`)];
  return posted.flatMap((e) => e?.lines ?? []).reduce((s, l) => s + (l.account === adults ? l.debit : 0n), 0n);
}

/**
 * FN2: a rule's account, or posting, in the entity's chart (PCA off → the CGNC accounts of FQ25, T126), as the posting
 * run and the close run post them: to read the lines posted, and to post the culls there.
 */
async function entityChart(tx: Tx, entity: LegalEntityDto) {
  const all = await ledgerAccounts(tx);
  const everything = chartOf(all, "cgnc", ["pca"]);
  const chart = chartOf(all, entity.accountingProfile.base, entity.accountingProfile.overlays);
  return { account: (number: string) => postingAccount(number, everything, chart), posting: (p: Posting) => inChart(p, everything, chart) };
}

const layingFlock = (b: BatchMoneyFacts, entry: bigint, s: { lifeMonths: number; cullValueCentimes: bigint }): LayingFlock => ({
  entry,
  entryDay: b.placedOn as FarmDay,
  lifeMonths: s.lifeMonths,
  cullValue: s.cullValueCentimes,
  started: b.started,
  out: b.out,
  sold: b.soldOut,
  closedOn: b.closedOn,
});

/** A cull's entry to post: `to`, its fiscal year's last day; `day`, its day or the first open month after it (FN5). */
type CullEntry = { source: string; to: FarmDay; day: FarmDay; posting: Posting | null; action: CloseAction };
const pending = (a: CloseAction) => a === "post" || a === "repost" || a === "reverse";

/**
 * FC6 classic (T125; FQ8, the accountant's opinion of 2026-12-16): each laying flock's exit entry on its cull day
 * (`cullPosting`), source `cull:<batch>:<cull day>` (FN7 versions), dated that day or the first open month after it
 * (FN5). The lines decide whether it changed, not the day: an entry already moved to an open month stays there. Only
 * the fiscal years not closed (FCX6) whose "hens" close entry doesn't carry its culls (`cullsInClose`, a run before
 * T125): a closed year is never posted again, and the close run posting the other year again hands its culls over. A
 * cull no longer there (a sale cancelled or moved, the batch reopened) is reversed. A flock without its schedule posts
 * nothing yet: typing it does (`saveHensSchedules`). Any other method: nothing.
 */
async function cullPlan(tx: Tx, ctx: TenantContext, entity: LegalEntityDto): Promise<CullEntry[]> {
  if (hensMethodOf(entity.accountingProfile, entity.hensMethod) !== "classic") return [];
  const [schedules, posted] = await Promise.all([
    tx.hensSchedule.findMany({ where: { organizationId: ctx.organizationId, legalEntityId: entity.id } }),
    sourceIdsStartingWith(tx, ctx, "finance", CULL_PREFIX),
  ]);
  if (schedules.length === 0 && posted.length === 0) return []; // most pushes: no laying flock on the books
  // ponytail: every batch's facts and every cull of the open years, recomputed on each posting run once a schedule is
  // typed; narrow to the layer batches changed since the last run if pushes slow down.
  const [batches, locked, chart] = await Promise.all([batchesForFinance(tx, ctx), lockedMonths(tx, ctx, entity.id), entityChart(tx, entity)]);
  const start = entity.fiscalYearStartMonth;
  const open = new Map<string, boolean>();
  const yearOf = async (day: FarmDay) => {
    const { from, to } = fiscalYearOf(day, start);
    if (!open.has(to)) {
      const close = await standingEntryFor(tx, ctx, "finance", closeSource("hens", entity.id, Number(to.slice(0, 4))));
      open.set(to, !(await yearClose(tx, ctx, entity.id, to)) && !(close && cullsInClose(close.lines, chart.account)));
    }
    return open.get(to) ? { from, to } : null;
  };
  const wanted = new Map<string, Posting | null>();
  const scheduleOf = new Map(schedules.map((s) => [s.batchId, s]));
  for (const b of batches) {
    const schedule = b.species === "layer" ? scheduleOf.get(b.id) : undefined;
    if (!schedule) continue;
    const entry = await adultsValue(tx, ctx, b.id, chart.account(HENS_ADULTS));
    if (entry === 0n) continue; // not on 23711
    const done = new Set<string>();
    for (const day of [...b.soldOut.map((s) => s.day), ...(b.closedOn ? [b.closedOn] : [])]) {
      const year = await yearOf(day as FarmDay);
      if (!year || done.has(year.to)) continue;
      done.add(year.to);
      for (const c of flockYear(layingFlock(b, entry, schedule), year.from, year.to).culls) {
        const rule = cullPosting(c);
        const posting = rule && chart.posting(rule); // in the entity's chart, as the close run's (FN2)
        if (rule && !posting) throw new Error(`${cullSource(b.id, c.day)}: an account has no home in this chart`); // a rule bug: accounts.test.ts
        wanted.set(cullSource(b.id, c.day), posting);
      }
    }
  }
  const plan: CullEntry[] = [];
  for (const source of new Set([...wanted.keys(), ...posted])) {
    const day = source.slice(-10) as FarmDay;
    if (!wanted.has(source) && !(await yearOf(day))) continue; // a closed year, or one whose close entry carries its culls
    const posting = wanted.get(source) ?? null;
    const standing = await standingEntryFor(tx, ctx, "finance", source);
    const moved = locked.has(monthOf(day)) ? (`${firstOpenMonth(monthOf(day), locked)}-01` as FarmDay) : day;
    plan.push({ source, to: fiscalYearOf(day, start).to, day: moved, posting, action: closeAction(standing, posting && { day: standing?.day ?? moved, lines: posting.lines }) });
  }
  return plan;
}

/**
 * FC6 classic (T125): posts the culls' exit entries that changed (`cullPlan`), in the caller's transaction, the legal
 * entity row-locked as the close run. Called by the posting run (FN7), a schedule typed and the close run. Returns the
 * entries posted.
 */
export async function postCulls(tx: Tx, ctx: TenantContext, legalEntityId: string): Promise<number> {
  const entity = await legalEntityIn(tx, ctx, legalEntityId);
  if (!entity) return 0;
  let posted = 0;
  for (const c of await cullPlan(tx, ctx, entity)) if (pending(c.action)) posted += await postVersion(tx, ctx, entity.id, c.source, c.day, c.posting);
  return posted;
}

/** FCX6: a cull of the fiscal year ending on `to` still to post: the year close waits for the close run, which posts it. */
export const cullsPending = async (tx: Tx, ctx: TenantContext, entity: LegalEntityDto, to: FarmDay) => (await cullPlan(tx, ctx, entity)).some((c) => c.to === to && pending(c.action));

/** The close run's "hens" kind (FCX4, FC6). */
export const closeHens = async (tx: Tx, ctx: TenantContext, entity: LegalEntityDto, year: FiscalYear): Promise<Posting | null> => (await hensAtClose(tx, ctx, entity, year)).posting;

/**
 * FC6 classic (T115), for the posting pipeline (FN7): each batch placed or changed, as a transfer to lay. A layer batch
 * transferred from pullets (SPEC-m3 B13) carries the pullet batch's production cost (`costsOn`, classic) on the transfer
 * day and its cost at the last year end it was open on (capitalised by that close), both from the same function; any
 * other batch, or the method not classic, carries 0, so a transfer posted under the classic method is reversed. Source
 * `lay:<layer batch>`: once per batch, versioned.
 */
export async function layEvents(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, changes: readonly PlacementChange[]): Promise<{ version: bigint; event: FarmEvent }[]> {
  const classic = hensMethodOf(entity.accountingProfile, entity.hensMethod) === "classic";
  const costs = new Map<string, Map<string, bigint>>();
  const costOn = async (id: string, day: FarmDay) => {
    if (!costs.has(day)) costs.set(day, await costsOn(tx, ctx, entity, day, true));
    return costs.get(day)!.get(id) ?? 0n;
  };
  const out: { version: bigint; event: FarmEvent }[] = [];
  for (const b of changes) {
    let amount = 0n;
    let capitalised = 0n;
    if (classic && b.fromBatchId) {
      amount = await costOn(b.fromBatchId, b.placedOn);
      capitalised = await costOn(b.fromBatchId, addFarmDays(fiscalYearOf(b.placedOn, entity.fiscalYearStartMonth).from, -1)); // 0: placed after it
    }
    out.push({ version: b.version, event: { type: "lay", id: `lay:${b.id}`, day: b.placedOn, amount, capitalised } });
  }
  return out;
}

const yearIn = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;
const MAX_LIFE = 240; // months: a sanity bound on what the owner types, not a business rule

export const SaveSchedules = z.object({ year: z.number().int(), values: z.record(z.string(), z.object({ life: z.string().trim().max(4), cull: z.string().trim().max(20) })) });

/**
 * FC6 classic (T115): the owner types each laying flock's laying period (months) and cull value (the whole flock, in
 * dirhams), never prefilled; both empty leaves a line as it is. Only a flock on 23711 in that fiscal year takes them,
 * the cull value within its entry value. Owner only, audited per flock. A schedule already typed is frozen once the
 * close run of the flock's entry year has posted (FCX4); a missing one can still be typed. Returns how many changed.
 */
export async function saveHensSchedules(ctx: TenantContext, input: unknown): Promise<Result<number, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND" | "COUNT_FROZEN">> {
  if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
  const parsed = SaveSchedules.safeParse(input);
  if (!parsed.success || !yearIn(parsed.data.year)) return fail("INVALID_INPUT");
  const [first] = await listLegalEntities(ctx);
  if (!first) return fail("NOT_FOUND");
  return db.$transaction(async (tx): Promise<Result<number, "INVALID_INPUT" | "NOT_FOUND" | "COUNT_FROZEN">> => {
    const entity = await legalEntityIn(tx, ctx, first.id); // row-locked, as the close run: no run posts meanwhile
    if (!entity) return fail("NOT_FOUND");
    const start = entity.fiscalYearStartMonth;
    const close = await hensAtClose(tx, ctx, entity, fiscalYearOf(countDay(parsed.data.year, start), start));
    const flocks = new Map(close.method === "classic" ? close.lines.filter((l) => l.species === "layer").map((l) => [l.id, l]) : []);
    let changed = 0;
    for (const [id, typed] of Object.entries(parsed.data.values)) {
      const flock = flocks.get(id);
      if (!flock) return fail("INVALID_INPUT"); // not a laying flock on 23711 this year, of this organisation
      if (typed.life === "" && typed.cull === "") continue;
      const schedule = scheduleOf(typed, flock.entry);
      if (!schedule) return fail("INVALID_INPUT");
      if (schedule.lifeMonths === flock.lifeMonths && schedule.cullValue === flock.cullValue) continue;
      if (flock.lifeMonths !== null && (await closePosted(tx, ctx, entity.id, countYearOf(flock.placedOn as FarmDay, start)))) return fail("COUNT_FROZEN");
      await putSchedule(tx, ctx, entity.id, id, schedule);
      changed++;
    }
    if (changed > 0) await postCulls(tx, ctx, entity.id); // T125: culls recorded before the schedule post now
    return ok(changed);
  }, SYNC_TX); // with the culls' postings: Prisma's 5 s default is too short on a busy host, as the close run's
}

/** What was typed, checked: a laying period of 1 to MAX_LIFE whole months, a cull value within the entry value; else null. */
function scheduleOf(typed: { life: string; cull: string }, entry: bigint) {
  const lifeMonths = /^\d{1,3}$/.test(typed.life) ? Number(typed.life) : 0;
  const cullValue = parseCentimes(typed.cull);
  return lifeMonths < 1 || lifeMonths > MAX_LIFE || cullValue === null || cullValue > entry ? null : { lifeMonths, cullValue };
}

/** Saves a flock's schedule, audited (a web action, not a sync mutation: no mutation id). */
async function putSchedule(tx: Tx, ctx: TenantContext, legalEntityId: string, batchId: string, { lifeMonths, cullValue }: { lifeMonths: number; cullValue: bigint }) {
  const key = { legalEntityId_batchId: { legalEntityId, batchId } };
  const before = await tx.hensSchedule.findUnique({ where: key });
  const row = await tx.hensSchedule.upsert({
    where: key,
    create: { id: uuidv7(), organizationId: ctx.organizationId, legalEntityId, batchId, lifeMonths, cullValueCentimes: cullValue, updatedBy: ctx.userId },
    update: { lifeMonths, cullValueCentimes: cullValue, updatedBy: ctx.userId },
  });
  await audit(tx, ctx, {
    entity: "HensSchedule",
    entityId: row.id,
    action: before ? "update" : "create",
    before: before ? { batchId, lifeMonths: before.lifeMonths, cullValueCentimes: String(before.cullValueCentimes) } : null,
    after: { batchId, lifeMonths, cullValueCentimes: String(cullValue) },
  });
}

export const SaveLayerSchedule = z.object({ batchId: z.uuid(), life: z.string().trim().max(4), cull: z.string().trim().max(20) });

/**
 * FN13 (§9 "Laying hens in the batch result", decided default to review): a laying flock's laying period (months) and
 * cull value (the whole flock, in dirhams), typed on /results for any farm and any books, never prefilled; the batch
 * result then depreciates its hens (`hensConsumed`). The same row is FC6's classic schedule: under the classic method
 * this is `saveHensSchedules` for the flock's entry year (owner only, the books' entry value, frozen once that close
 * posted). Otherwise it is a management figure only, nothing posts from it: the owner or the manager types it, the cull
 * value within FN13's entry value (the price paid, VAT included, or the pullets' cost). Returns 1 if it changed, else 0.
 */
export async function saveLayerSchedule(ctx: TenantContext, input: unknown): Promise<Result<number, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND" | "COUNT_FROZEN">> {
  if (!can(ctx, "finance.record")) return fail("FORBIDDEN");
  const parsed = SaveLayerSchedule.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT");
  const { batchId, ...typed } = parsed.data;
  const [entity] = await listLegalEntities(ctx);
  if (!entity) return fail("NOT_FOUND");
  if (hensMethodOf(entity.accountingProfile, entity.hensMethod) === "classic") {
    if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
    const batch = (await batchesForFinance(db, ctx)).find((b) => b.id === batchId);
    if (!batch) return fail("NOT_FOUND");
    return saveHensSchedules(ctx, { year: countYearOf(batch.placedOn as FarmDay, entity.fiscalYearStartMonth), values: { [batchId]: typed } });
  }
  // A read on the pool, as batchResults: FN13 for the entry value; only the write and its audit share a transaction
  const flock = (await batchResultsIn(db, ctx)).find((r) => r.id === batchId);
  if (!flock) return fail("NOT_FOUND"); // another organisation's, or none
  const schedule = flock.hens && scheduleOf(typed, flock.hens.entry);
  if (!schedule) return fail("INVALID_INPUT"); // not a laying flock, or not a valid schedule
  const was = flock.hens!.schedule;
  if (was && was.lifeMonths === schedule.lifeMonths && was.cullValue === schedule.cullValue) return ok(0);
  await db.$transaction((tx) => putSchedule(tx, ctx, entity.id, batchId, schedule));
  return ok(1);
}
