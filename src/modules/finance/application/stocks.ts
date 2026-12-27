import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db, type Tx } from "@/lib/db";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { parseCentimes } from "@/lib/kernel/money";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { can } from "@/lib/permissions";
import type { TenantContext } from "@/lib/tenant";
import { houseAreas, legalEntityIn, listLegalEntities, type LegalEntityDto } from "@/modules/farm-registry";
import { eggStockOnDay } from "@/modules/eggs";
import { batchesForFinance, lastWeighings, type BatchMoneyFacts } from "@/modules/flock";
import { stockOnDay, stockValueOnDay } from "@/modules/inventory";
import { lastSales } from "@/modules/sales";
import { placedAssets } from "@/modules/finance/application/assets";
import { batchResultsIn } from "@/modules/finance/application/batch-results";
import { closePosted } from "@/modules/finance/application/count";
import { hensAtClose } from "@/modules/finance/application/hens";
import { countDay } from "@/modules/finance/domain/count";
import { fiscalYearOf } from "@/modules/finance/domain/entry";
import { depreciationShares } from "@/modules/finance/domain/production-cost";
import type { ExceptionalDay } from "@/modules/finance/domain/in-progress";
import {
  batchesAtClose,
  confirmBasis,
  eggsAtClose,
  MEAT_TYPES,
  PRICE_SOURCES,
  stocksAtClose,
  stockValueReason,
  yearEndBatches,
  yearEndProvision,
  yearEndStock,
  type BatchAtClose,
  type ConfirmedBasis,
  type EggsAtClose,
  type EngagedCosts,
  type PriceSource,
  type StockAtClose,
  type ValueBasis,
} from "@/modules/finance/domain/stocks";
import type { Posting } from "@/modules/finance/domain/posting";

// SPEC-finance FC5 (T108): bought stock at the close; FC4 (T109): batches in progress; FC5 (T113): eggs. Reads
// inventory, flock, sales and eggs through their index; writes only YearEndValue.

const date = (day: string) => new Date(`${day}T00:00:00Z`);

/** Each stock item on the count day: counted (else book) quantity, its cost that day, the owner's current value and reason (T131). */
export async function stockLinesAtClose(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<StockAtClose[]> {
  const where = { organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(day), kind: "stock" };
  const [items, values, counted, current] = await Promise.all([
    stockOnDay(tx, ctx, day),
    stockValueOnDay(tx, ctx, day, entity.vatRegistered),
    tx.yearEndCount.findMany({ where, select: { subjectId: true, quantity: true } }),
    tx.yearEndValue.findMany({ where, select: { subjectId: true, valueCentimes: true, reason: true } }),
  ]);
  const reasons = new Map(current.flatMap((c) => (c.reason ? [[c.subjectId, c.reason] as const] : [])));
  return stocksAtClose(items, values, new Map(counted.map((c) => [c.subjectId, c.quantity])), new Map(current.map((c) => [c.subjectId, c.valueCentimes])), reasons);
}

/**
 * FC4: each batch open at the end of the last day: birds on hand counted (FC3), else from flock; birds sold up to that
 * day, with their weight; its production cost engaged to that day (FQ19: FN13's costs of production categories, plus
 * its share of the fiscal year's depreciation of the production assets of its house and farm), net of the VAT a
 * registered entity recovers (T129); its last weighing and the farm's last sale of that type (FQ20) up to that day; the
 * owner's confirmed basis of its current value (T130: a row with a source); and, for each of its days of exceptional
 * mortality (T129), the same facts on that day.
 */
export async function batchLinesAtClose(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<BatchAtClose[]> {
  const where = { organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(day), kind: "batch" };
  const [batches, weighings, sales, counted, current, assets, houses] = await Promise.all([
    batchesForFinance(tx, ctx, day),
    lastWeighings(tx, ctx, day),
    lastSales(tx, ctx, day),
    tx.yearEndCount.findMany({ where, select: { subjectId: true, quantity: true } }),
    tx.yearEndValue.findMany({ where: { ...where, priceSource: { not: null } } }),
    placedAssets(tx, ctx, entity.id),
    houseAreas(tx, ctx),
  ]);
  const open = batches.filter((b) => b.closedOn === null); // as of the day: placed by then, not closed by then
  const year = fiscalYearOf(day, entity.fiscalYearStartMonth);
  // The production cost engaged by a day of the year (the last, or one of exceptional mortality): its depreciation
  // counted up to that day, so a day before the year begins takes none, as the last day takes none of an earlier year.
  const engagedOn = async (on: FarmDay) => {
    const results = await batchResultsIn(tx, ctx, on, true, undefined, entity.vatRegistered);
    // a laying flock, listed but valued by FC6: its hens' entry value engaged, not FN13's part used up (§9 "Laying hens in the batch result")
    const costs = new Map(results.map((r) => [r.id, { ...r.costs, chicks: r.costs.chicks + (r.hens?.entry ?? 0n) }]));
    const depreciation = depreciationShares(assets, houses, open.map((b) => ({ id: b.id, houseId: b.houseId, placedOn: b.placedOn, until: on })), year, entity.fiscalYearStartMonth);
    return (id: string): EngagedCosts => {
      const c = costs.get(id);
      return { direct: c ? c.chicks + c.consumption + c.other + c.direct : 0n, depreciation: depreciation.get(id) ?? 0n, indirect: c?.allocated ?? 0n };
    };
  };
  const sold = (b: BatchMoneyFacts) => ({ birds: b.sold, grams: b.soldOut.every((s) => s.grams > 0) ? b.soldGrams : null }); // a sale by the head may have no weight
  // ponytail: each flagged day reads its own facts (FN13 as of that day); a long epidemic flagged day by day costs a
  // dozen queries a day on the close screen. Only the meat batches' days: the others are not valued here (FC6).
  const exceptionalOf = (b: BatchMoneyFacts) => (MEAT_TYPES.includes(b.species) ? b.exceptional : []);
  const exceptionalDays = [...new Set(open.flatMap((b) => exceptionalOf(b).map((x) => x.day)))].sort() as FarmDay[];
  const [engaged, ...onDays] = await Promise.all([
    engagedOn(day),
    ...exceptionalDays.map(async (on) => {
      const [facts, weighed, engagedThen] = await Promise.all([batchesForFinance(tx, ctx, on), lastWeighings(tx, ctx, on), engagedOn(on)]);
      return { facts: new Map(facts.map((b) => [b.id, b])), weighed, engaged: engagedThen };
    }),
  ]);
  const exceptional = (b: BatchMoneyFacts): ExceptionalDay[] =>
    exceptionalOf(b).map((x) => {
      const then = onDays[exceptionalDays.indexOf(x.day as FarmDay)];
      const facts = then.facts.get(b.id)!;
      const c = then.engaged(b.id);
      return { day: x.day, dead: x.dead, onHand: facts.onHand, sold: sold(facts), weighing: then.weighed.get(b.id) ?? null, engaged: c.direct + c.depreciation + c.indirect };
    });
  const count = new Map(counted.map((c) => [c.subjectId, c.quantity]));
  const typeOf = new Map(batches.map((b) => [b.id, `${b.farmId}:${b.species}`]));
  const last = new Map<string, (typeof sales)[number]>(); // the farm's last sale of each production type
  for (const sale of sales) {
    const key = typeOf.get(sale.batchId);
    const seen = key && last.get(key);
    if (key && (!seen || sale.day > seen.day || (sale.day === seen.day && sale.id > seen.id))) last.set(key, sale);
  }
  return batchesAtClose(
    open.map((b) => ({ id: b.id, farmId: b.farmId, houseName: b.houseName, species: b.species, onHand: count.get(b.id) ?? b.onHand, sold: b.sold, soldGrams: sold(b).grams, costs: engaged(b.id), exceptional: exceptional(b) })),
    weighings,
    last,
    new Map(current.map((c) => [c.subjectId, basisOf(c)])),
  );
}

type ValueRow = { id: string; priceSource: string | null; valueCentimes: bigint; pointOfSaleCentimes: bigint | null; reason: string | null; weighingDay: Date | null; weighingCount: number | null; weighingGrams: number | null; proofFileId: string | null };
const basisOf = (r: ValueRow): ValueBasis => ({
  id: r.id,
  source: r.priceSource as PriceSource,
  price: r.valueCentimes,
  costs: r.pointOfSaleCentimes ?? 0n,
  reason: r.reason,
  weighing: r.weighingDay && r.weighingCount !== null && r.weighingGrams !== null ? { day: r.weighingDay.toISOString().slice(0, 10), count: r.weighingCount, totalGrams: r.weighingGrams } : null,
  proofFileId: r.proofFileId,
});
const basisColumns = (b: ConfirmedBasis) => ({
  valueCentimes: b.price,
  priceSource: b.source,
  pointOfSaleCentimes: b.costs,
  reason: b.reason,
  weighingDay: b.weighing ? date(b.weighing.day) : null,
  weighingCount: b.weighing?.count ?? null,
  weighingGrams: b.weighing?.totalGrams ?? null,
});
/** What the audit keeps of a basis: every figure, as text. */
const basisAudit = (day: string, subjectId: string, b: ConfirmedBasis) => ({
  day,
  subjectId,
  priceSource: b.source,
  priceCentimes: String(b.price),
  pointOfSaleCentimes: String(b.costs),
  reason: b.reason,
  weighing: b.weighing && { day: b.weighing.day, count: b.weighing.count, totalGrams: b.weighing.totalGrams },
});
const sameBasis = (a: ConfirmedBasis | null, b: ValueBasis | null) => JSON.stringify(a && basisAudit("", "", a)) === JSON.stringify(b && basisAudit("", "", b));

/** FC5 (T113): each farm's eggs on the count day, book (eggs' E2) and counted quantities, and the owner's value per egg. */
export async function eggLinesAtClose(tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<EggsAtClose[]> {
  const where = { organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(day), kind: "eggs" };
  const [stock, counted, perEgg] = await Promise.all([
    eggStockOnDay(tx, ctx, day),
    tx.yearEndCount.findMany({ where, select: { subjectId: true, quantity: true } }),
    tx.yearEndValue.findMany({ where, select: { subjectId: true, valueCentimes: true } }),
  ]);
  return eggsAtClose(stock, new Map(counted.map((c) => [c.subjectId, c.quantity])), new Map(perEgg.map((v) => [v.subjectId, v.valueCentimes])));
}

/** The close run's "batch" kind (FCX4, FC4): D 31322 / C 71311. */
export const closeBatches = async (tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<Posting | null> => yearEndBatches(await batchLinesAtClose(tx, ctx, entity, day));

/** The close run's "stock" kind (FCX4): D 31x / C the 6124 leaves, and D 3152 / C 71321 for the eggs. */
export const closeStock = async (tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<Posting | null> =>
  yearEndStock(await stockLinesAtClose(tx, ctx, entity, day), await eggLinesAtClose(tx, ctx, entity, day));

/** The close run's "provision" kind (FCX4): D 61961 / C 3912 for the stock lines, C 3913 for the batches, below cost. */
export const closeProvision = async (tx: Tx, ctx: TenantContext, entity: LegalEntityDto, day: FarmDay): Promise<Posting | null> =>
  yearEndProvision(await stockLinesAtClose(tx, ctx, entity, day), await batchLinesAtClose(tx, ctx, entity, day));

const yearIn = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;

const BatchBasis = z.object({ source: z.union([z.enum(PRICE_SOURCES), z.literal("")]), price: z.string().trim().max(20), costs: z.string().trim().max(20), reason: z.string().trim().max(500) });
export const SaveValues = z.object({
  year: z.number().int(),
  values: z.record(z.string(), z.string().trim().max(20)),
  reasons: z.record(z.string(), z.string().trim().max(500)).default({}), // T131: a stock line's, read with its value
  batches: z.record(z.string(), BatchBasis).default({}),
});

/**
 * FC5, FQ20: saves the owner's current value of stock lines (the whole line, in dirhams); an empty one removes it, so
 * the line is at cost again. Only a line valued at cost takes one. T131: a value below cost needs its reason in
 * `reasons` (`stockValueReason`); a reason without a provision is not kept. FC4, FQ20 (T130): a meat batch open on
 * the last day takes a basis in `batches` (`confirmBasis`: the price's source, its price per kg or per head, the point-of-sale
 * costs, the reason; no source: back to the suggestion), never a whole value. FC5, FQ18 (T113): a farm's value per egg
 * (in dirhams, to the centime), for eggs that post (with the PCA). FC6 (T114): a layer or pullet batch's current value of one bird, under the simplified
 * method. Owner only, audited per line. Once the year's close run has posted, frozen as the
 * count (FCX4), except a value given to a line the run now refuses without one (a batch or eggs of the last day
 * synced after it, a batch's provision still to confirm, a stock's provision without its reason). Returns how many
 * lines changed.
 */
export async function saveYearEndValues(
  ctx: TenantContext,
  input: unknown,
): Promise<Result<number, "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND" | "COUNT_FROZEN" | "LAST_SALE_PRICE_DIFFERS" | "PROVISION_REASON_REQUIRED">> {
  if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
  const parsed = SaveValues.safeParse(input);
  if (!parsed.success || !yearIn(parsed.data.year)) return fail("INVALID_INPUT");
  const [first] = await listLegalEntities(ctx);
  if (!first) return fail("NOT_FOUND");
  return db.$transaction(async (tx): Promise<Result<number, "INVALID_INPUT" | "NOT_FOUND" | "COUNT_FROZEN" | "LAST_SALE_PRICE_DIFFERS" | "PROVISION_REASON_REQUIRED">> => {
    const entity = await legalEntityIn(tx, ctx, first.id); // row-locked, as the close run: no run posts meanwhile
    if (!entity) return fail("NOT_FOUND");
    const frozen = await closePosted(tx, ctx, entity.id, parsed.data.year);
    const day = countDay(parsed.data.year, entity.fiscalYearStartMonth);
    const hens = await hensAtClose(tx, ctx, entity, fiscalYearOf(day, entity.fiscalYearStartMonth));
    const batches = new Map((await batchLinesAtClose(tx, ctx, entity, day)).filter((b) => b.valued).map((b) => [b.id, b]));
    const lines = new Map<string, { kind: "stock" | "eggs" | "hens"; current: bigint | null; missing?: boolean; toConfirm?: boolean; cost?: bigint; reason?: string | null }>([
      ...(await stockLinesAtClose(tx, ctx, entity, day)).flatMap((l) =>
        l.cost === null ? [] : [[l.id, { kind: "stock" as const, current: l.current, cost: l.cost, reason: l.reason, toConfirm: l.toConfirm }] as const],
      ),
      ...(await eggLinesAtClose(tx, ctx, entity, day)).flatMap((e) => (e.posted ? [[e.farmId, { kind: "eggs" as const, current: e.perEgg, missing: e.missing }] as const] : [])),
      ...(hens.method === "simplified" ? hens.lines.map((h) => [h.id, { kind: "hens" as const, current: h.perBird, missing: h.missing }] as const) : []),
    ]);
    const changes: { id: string; kind: "stock" | "eggs" | "hens"; value: bigint | null; reason: string | null }[] = [];
    for (const [id, text] of Object.entries(parsed.data.values)) {
      const line = lines.get(id);
      if (!line) return fail("INVALID_INPUT"); // not a valued stock line, farm with eggs or flock of this organisation
      const value = text === "" ? null : parseCentimes(text);
      if (text !== "" && value === null) return fail("INVALID_INPUT");
      const reason = line.cost === undefined ? ok(null) : stockValueReason(line.cost, value, parsed.data.reasons[id] || null); // T131
      if (value === line.current && reason.ok && reason.value === (line.reason ?? null)) continue;
      if (frozen && !((line.missing || line.toConfirm) && value !== null)) return fail("COUNT_FROZEN"); // after the run: what it refuses only
      if (!reason.ok) return reason; // also an unchanged value typed before T131: its reason first
      changes.push({ id, kind: line.kind, value, reason: reason.value });
    }
    const confirmed: { line: BatchAtClose; basis: ConfirmedBasis | null }[] = [];
    for (const [id, typed] of Object.entries(parsed.data.batches)) {
      const line = batches.get(id);
      if (!line) return fail("INVALID_INPUT"); // not a meat batch of this organisation open on the last day
      const price = typed.price === "" ? null : parseCentimes(typed.price);
      const costs = typed.costs === "" ? 0n : parseCentimes(typed.costs);
      if ((typed.price !== "" && price === null) || costs === null) return fail("INVALID_INPUT");
      const basis = confirmBasis(line, { source: typed.source || null, price, costs, reason: typed.reason || null });
      if (!basis.ok) return basis;
      if (sameBasis(basis.value, line.basis)) continue;
      if (frozen && !((line.missing || line.toConfirm) && basis.value !== null)) return fail("COUNT_FROZEN"); // after the run: what it refuses only
      confirmed.push({ line, basis: basis.value });
    }
    for (const { id, kind, value, reason } of changes) {
      const key = { legalEntityId_day_subjectId: { legalEntityId: entity.id, day: date(day), subjectId: id } };
      const before = await tx.yearEndValue.findUnique({ where: key });
      const row =
        value === null
          ? await tx.yearEndValue.delete({ where: key }) // removed: it was there (value ≠ current)
          : await tx.yearEndValue.upsert({
              where: key,
              create: { id: uuidv7(), organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(day), kind, subjectId: id, valueCentimes: value, reason, updatedBy: ctx.userId },
              update: { valueCentimes: value, reason, updatedBy: ctx.userId },
            });
      const stock = kind === "stock"; // T131: a stock line's reason in the audit
      await audit(tx, ctx, {
        entity: "YearEndValue",
        entityId: row.id,
        action: value === null ? "delete" : before ? "update" : "create",
        before: before ? { day, subjectId: id, valueCentimes: String(before.valueCentimes), ...(stock && { reason: before.reason }) } : null,
        after: value === null ? null : { day, subjectId: id, valueCentimes: String(value), ...(stock && { reason }) },
      }); // a web action, not a sync mutation: no mutation id
    }
    for (const { line, basis } of confirmed) {
      const key = { legalEntityId_day_subjectId: { legalEntityId: entity.id, day: date(day), subjectId: line.id } };
      const before = line.basis;
      // The proof is of a source and a price: a new one of either drops it (the file stays, its id in the audit's before).
      const proofFileId = before && basis && before.source === basis.source && before.price === basis.price ? before.proofFileId : null;
      const row =
        basis === null
          ? await tx.yearEndValue.delete({ where: key }) // back to the suggestion: it was there (basis ≠ before)
          : await tx.yearEndValue.upsert({
              where: key, // a row typed before T130 (no source) is replaced
              create: { id: uuidv7(), organizationId: ctx.organizationId, legalEntityId: entity.id, day: date(day), kind: "batch", subjectId: line.id, ...basisColumns(basis), updatedBy: ctx.userId },
              update: { ...basisColumns(basis), proofFileId, updatedBy: ctx.userId },
            });
      await audit(tx, ctx, {
        entity: "YearEndValue",
        entityId: row.id,
        action: basis === null ? "delete" : before ? "update" : "create",
        before: before ? { ...basisAudit(day, line.id, before), proofFileId: before.proofFileId } : null,
        after: basis === null ? null : { ...basisAudit(day, line.id, basis), proofFileId },
      });
    }
    return ok(changes.length + confirmed.length);
  });
}

/**
 * FC4, FQ20 (T130), ADR-011: the proof of a batch's price (an invoice, a price list) the upload route has just stored,
 * attached once to the owner's confirmed basis. Optional: the accountant asks for it. Owner only, audited.
 */
export async function attachValueProof(ctx: TenantContext, valueId: string, fileId: string, inTx?: Tx): Promise<Result<void>> {
  if (!can(ctx, "finance.manage")) return fail("FORBIDDEN");
  const attach = async (tx: Tx) => {
    const mine = { id: valueId, organizationId: ctx.organizationId, kind: "batch", priceSource: { not: null } };
    // Conditional update: of two uploads at once, only the first attaches.
    const { count } = await tx.yearEndValue.updateMany({ where: { ...mine, proofFileId: null }, data: { proofFileId: fileId } });
    if (count === 0) return (await tx.yearEndValue.count({ where: mine })) ? fail("FILE_ALREADY_ATTACHED") : fail("NOT_FOUND");
    await audit(tx, ctx, { entity: "YearEndValue", entityId: valueId, action: "update", before: { proofFileId: null }, after: { proofFileId: fileId } });
    return ok(undefined);
  };
  return inTx ? attach(inTx) : db.$transaction(attach); // inTx: the upload's own transaction
}
