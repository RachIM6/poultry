import type { Disposal, ManureRemoval, RodentCheck, Visit } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { db, type Tx } from "@/lib/db";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { systemClock } from "@/lib/kernel/clock";
import { latestRecordableDay, type FarmDay } from "@/lib/kernel/farm-day";
import { can, withoutMoney } from "@/lib/permissions";
import { defineMutation, recordChange, type SyncRegistry } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import {
  BIOSECURITY_MUTATIONS as M,
  EditCleanoutStep,
  EditDisposal,
  EditManure,
  EditRodentCheck,
  EditVisit,
  RecordCleanoutStep,
  RecordDisposal,
  RecordManure,
  RecordRodentCheck,
  RecordVisit,
  StartCleanout,
  checkDisposal,
  checkManure,
  checkStep,
  MANURE_MONEY,
  manureSale,
  cleanedOutSince,
  type CleanoutDto,
  type CleanoutStepDto,
  type CleanoutStepKey,
  visitZone,
  type DisposalDto,
  type ManureRemovalDto,
  type RodentCheckDto,
  type VisitDto,
} from "@/modules/biosecurity/schema";
import { farmBelongsTo, houseOf } from "@/modules/farm-registry";
import { batchFacts } from "@/modules/flock";

// SPEC-m2-compliance §4, light module: the logs a farm keeps on the phone, applied by POST /api/sync/push.
// Records are never deleted (D6): they are the evidence an inspection asks for.

const day = (d: string) => new Date(`${d}T00:00:00Z`); // a calendar date
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const days = <C extends { day?: string }>(c: C) => ({ ...c, day: c.day === undefined ? undefined : day(c.day) }); // a change's columns

// Rows as the phone stores them.
type StepRow = { id: string; step: string; day: Date; product: string | null; dose: string | null; productLot: string | null; note: string | null };
const stepDto = (s: StepRow): CleanoutStepDto => ({ id: s.id, step: s.step as CleanoutStepKey, day: dayOf(s.day), product: s.product, dose: s.dose, productLot: s.productLot, note: s.note });
const visitDto = (v: Visit): VisitDto => ({
  id: v.id,
  farmId: v.farmId,
  enteredAt: v.enteredAt.toISOString(),
  visitor: v.visitor,
  vehicle: v.vehicle,
  purpose: v.purpose as VisitDto["purpose"],
  recentFarm: v.recentFarm,
  wheelsDisinfected: v.wheelsDisinfected,
  footbath: v.footbath,
  farmClothing: v.farmClothing,
  zone: v.zone as VisitDto["zone"],
});
const disposalDto = (d: Disposal): DisposalDto => ({ id: d.id, farmId: d.farmId, day: dayOf(d.day), batchId: d.batchId, birds: d.birds, weightGrams: d.weightGrams, method: d.method as DisposalDto["method"], methodNote: d.methodNote });
const manureDto = (m: ManureRemoval): ManureRemovalDto => ({
  id: m.id,
  farmId: m.farmId,
  day: dayOf(m.day),
  houseId: m.houseId,
  batchId: m.batchId,
  quantityKg: m.quantityKg,
  destination: m.destination as ManureRemovalDto["destination"],
  recipient: m.recipient,
  spreadDeclared: m.spreadDeclared,
  ...(m.amountCentimes !== null && { amountCentimes: String(m.amountCentimes), paymentMethod: m.paymentMethod as ManureRemovalDto["paymentMethod"], treasuryId: m.treasuryId }),
});
/** T135: a removal's money as stored (none: null). */
const manureColumns = (m: ManureRemovalDto) => ({ amountCentimes: m.amountCentimes ? BigInt(m.amountCentimes) : null, paymentMethod: m.paymentMethod ?? null, treasuryId: m.treasuryId ?? null });
// T135: a removal may be a sale in the books, its day a posting day: never in the future (as the sales module)
const inFuture = (d: string) => d > latestRecordableDay(systemClock);
/** SPEC I5: a role without money.read never types a removal's money, not even to clear it. */
const typesMoney = (ctx: TenantContext, fields: object) => !can(ctx, "money.read") && MANURE_MONEY.some((k) => (fields as Record<string, unknown>)[k] !== undefined);
const rodentDto = (r: RodentCheck): RodentCheckDto => ({ id: r.id, farmId: r.farmId, houseId: r.houseId, day: dayOf(r.day), action: r.action as RodentCheckDto["action"], product: r.product, proofFileId: r.proofFileId });

/** D6: what a correction overwrote, for the audit's `before`. */
const overwritten = (before: object, changes: object) => Object.fromEntries(Object.keys(changes).map((k) => [k, before[k as keyof typeof before]]));

/** The clean-out as the phone stores it: header and steps in one record. */
async function cleanoutDto(tx: Tx, id: string): Promise<CleanoutDto> {
  const c = await tx.cleanout.findUniqueOrThrow({ where: { id }, include: { steps: { orderBy: { id: "asc" } } } });
  return { id: c.id, farmId: c.farmId, houseId: c.houseId, afterBatchId: c.afterBatchId, startedOn: dayOf(c.startedOn), steps: c.steps.map(stepDto) };
}

/** The farm, and the house and batch when given, are the caller's organisation's and belong together. */
async function placeOf(tx: Tx, ctx: TenantContext, r: { farmId: string; houseId?: string | null; batchId?: string | null }): Promise<Result<void>> {
  if (!(await farmBelongsTo(tx, ctx, r.farmId))) return fail("NOT_FOUND");
  if (r.houseId && (await houseOf(tx, ctx, r.houseId))?.farmId !== r.farmId) return fail("NOT_FOUND");
  if (r.batchId) {
    const batch = await batchFacts(tx, ctx, r.batchId);
    if (batch?.farmId !== r.farmId || (r.houseId && batch.houseId !== r.houseId)) return fail("NOT_FOUND");
  }
  return ok(undefined);
}

export const biosecuritySync: SyncRegistry = {
  mutations: {
    [M.recordVisit]: defineMutation({
      schema: RecordVisit,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, farmId, enteredAt, ...fields }, meta) {
        if (!(await farmBelongsTo(tx, ctx, farmId))) return fail("NOT_FOUND");
        const zone = visitZone(fields);
        if (!zone.ok) return zone;
        if (await tx.visit.findUnique({ where: { id }, select: { id: true } })) return fail("ALREADY_EXISTS");
        await tx.visit.create({ data: { id, organizationId: ctx.organizationId, farmId, enteredAt: new Date(enteredAt), ...fields, recordedBy: ctx.userId } });
        const dto: VisitDto = { id, farmId, enteredAt, ...fields };
        await recordChange(tx, ctx, "visit", id, dto);
        await audit(tx, ctx, { entity: "Visit", entityId: id, action: "create", after: dto, ...meta });
        return ok(undefined);
      },
    }),
    [M.recordDisposal]: defineMutation({
      schema: RecordDisposal,
      action: "biosecurity.record",
      async apply(tx, ctx, dto: DisposalDto, meta) {
        const place = await placeOf(tx, ctx, dto);
        if (!place.ok) return place;
        const checked = checkDisposal(dto);
        if (!checked.ok) return checked;
        if (await tx.disposal.findUnique({ where: { id: dto.id }, select: { id: true } })) return fail("ALREADY_EXISTS");
        await tx.disposal.create({ data: { ...dto, organizationId: ctx.organizationId, day: day(dto.day), recordedBy: ctx.userId } });
        await recordChange(tx, ctx, "disposal", dto.id, dto);
        await audit(tx, ctx, { entity: "Disposal", entityId: dto.id, action: "create", after: dto, ...meta });
        return ok(undefined);
      },
    }),
    [M.recordManure]: defineMutation({
      schema: RecordManure,
      action: "biosecurity.record",
      async apply(tx, ctx, fields: ManureRemovalDto, meta) {
        if (typesMoney(ctx, fields)) return fail("FORBIDDEN");
        if (inFuture(fields.day)) return fail("DAY_IN_FUTURE");
        const sale = manureSale({ ...fields, spreadDeclared: fields.spreadDeclared ?? false });
        if (!sale.ok) return sale;
        const dto = sale.value;
        const place = await placeOf(tx, ctx, dto);
        if (!place.ok) return place;
        const checked = checkManure(dto);
        if (!checked.ok) return checked;
        if (await tx.manureRemoval.findUnique({ where: { id: dto.id }, select: { id: true } })) return fail("ALREADY_EXISTS");
        await tx.manureRemoval.create({ data: { ...dto, ...manureColumns(dto), organizationId: ctx.organizationId, day: day(dto.day), recordedBy: ctx.userId } });
        await recordChange(tx, ctx, "manureRemoval", dto.id, dto);
        await audit(tx, ctx, { entity: "ManureRemoval", entityId: dto.id, action: "create", after: dto, ...meta });
        return ok(undefined);
      },
    }),
    // BS4: after the house's batch has closed, once per batch.
    [M.startCleanout]: defineMutation({
      schema: StartCleanout,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, houseId, afterBatchId, startedOn }, meta) {
        const house = await houseOf(tx, ctx, houseId);
        const batch = await batchFacts(tx, ctx, afterBatchId);
        if (!house || !batch || batch.houseId !== houseId) return fail("NOT_FOUND"); // the batch that left this house
        if (batch.status !== "closed") return fail("BATCH_NOT_CLOSED");
        if (await tx.cleanout.findFirst({ where: { OR: [{ id }, { afterBatchId }] }, select: { id: true } })) return fail("CLEANOUT_ALREADY_STARTED");
        await tx.cleanout.create({ data: { id, organizationId: ctx.organizationId, farmId: house.farmId, houseId, afterBatchId, startedOn: day(startedOn), startedBy: ctx.userId } });
        const dto = await cleanoutDto(tx, id);
        await recordChange(tx, ctx, "cleanout", id, dto);
        await audit(tx, ctx, { entity: "Cleanout", entityId: id, action: "create", after: dto, ...meta });
        return ok(undefined);
      },
    }),
    [M.recordCleanoutStep]: defineMutation({
      schema: RecordCleanoutStep,
      action: "biosecurity.record",
      async apply(tx, ctx, { cleanoutId, ...step }, meta) {
        if (!(await tx.cleanout.findFirst({ where: { id: cleanoutId, organizationId: ctx.organizationId }, select: { id: true } }))) return fail("NOT_FOUND");
        const before = await cleanoutDto(tx, cleanoutId);
        const checked = checkStep(before.steps, step);
        if (!checked.ok) return checked;
        await tx.cleanoutStep.create({ data: { ...step, cleanoutId, day: day(step.day), recordedBy: ctx.userId } });
        await recordChange(tx, ctx, "cleanout", cleanoutId, await cleanoutDto(tx, cleanoutId));
        await audit(tx, ctx, { entity: "CleanoutStep", entityId: step.id, action: "create", after: { cleanoutId, ...step }, ...meta });
        return ok(undefined);
      },
    }),
    [M.recordRodentCheck]: defineMutation({
      schema: RecordRodentCheck,
      action: "biosecurity.record",
      async apply(tx, ctx, fields, meta) {
        const place = await placeOf(tx, ctx, fields);
        if (!place.ok) return place;
        if (await tx.rodentCheck.findUnique({ where: { id: fields.id }, select: { id: true } })) return fail("ALREADY_EXISTS");
        await tx.rodentCheck.create({ data: { ...fields, organizationId: ctx.organizationId, day: day(fields.day), recordedBy: ctx.userId } });
        const dto: RodentCheckDto = { ...fields, proofFileId: null };
        await recordChange(tx, ctx, "rodentCheck", dto.id, dto);
        await audit(tx, ctx, { entity: "RodentCheck", entityId: dto.id, action: "create", after: dto, ...meta });
        return ok(undefined);
      },
    }),

    // D6: corrections. Whoever may record may correct (BS9); the corrected record is re-checked like a new one, and
    // the audit keeps what it overwrote. The register and the inspection pack print the record as corrected.
    [M.editVisit]: defineMutation({
      schema: EditVisit,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, changes }, meta) {
        const row = await tx.visit.findFirst({ where: { id, organizationId: ctx.organizationId } });
        if (!row) return fail("NOT_FOUND");
        const before = visitDto(row);
        const dto = { ...before, ...changes };
        const zone = visitZone(dto);
        if (!zone.ok) return zone;
        await tx.visit.update({ where: { id }, data: changes });
        await recordChange(tx, ctx, "visit", id, dto);
        await audit(tx, ctx, { entity: "Visit", entityId: id, action: "update", before: overwritten(before, changes), after: changes, ...meta });
        return ok(undefined);
      },
    }),
    [M.editDisposal]: defineMutation({
      schema: EditDisposal,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, changes }, meta) {
        const row = await tx.disposal.findFirst({ where: { id, organizationId: ctx.organizationId } });
        if (!row) return fail("NOT_FOUND");
        const before = disposalDto(row);
        const dto = { ...before, ...changes };
        const place = await placeOf(tx, ctx, dto);
        if (!place.ok) return place;
        const checked = checkDisposal(dto);
        if (!checked.ok) return checked;
        await tx.disposal.update({ where: { id }, data: days(changes) });
        await recordChange(tx, ctx, "disposal", id, dto);
        await audit(tx, ctx, { entity: "Disposal", entityId: id, action: "update", before: overwritten(before, changes), after: changes, ...meta });
        return ok(undefined);
      },
    }),
    [M.editManure]: defineMutation({
      schema: EditManure,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, changes }, meta) {
        await lockManure(tx, ctx, id);
        const row = await tx.manureRemoval.findFirst({ where: { id, organizationId: ctx.organizationId } });
        if (!row) return fail("NOT_FOUND");
        if (typesMoney(ctx, changes)) return fail("FORBIDDEN");
        if (changes.day && inFuture(changes.day)) return fail("DAY_IN_FUTURE");
        const before = manureDto(row);
        // T135: once priced, the destination and the day move the books: only a money role may change them
        if (row.amountCentimes !== null && !can(ctx, "money.read") && ((changes.destination ?? before.destination) !== before.destination || (changes.day ?? before.day) !== before.day)) return fail("FORBIDDEN");
        const sale = manureSale({ ...before, ...changes }); // T135: money only on a sale; changed from `sold`, it goes
        if (!sale.ok) return sale;
        const dto = sale.value;
        const place = await placeOf(tx, ctx, dto);
        if (!place.ok) return place;
        const checked = checkManure(dto); // a spreading recorded before the declaration existed needs it on correction
        if (!checked.ok) return checked;
        const money = MANURE_MONEY as readonly string[];
        const facts = Object.fromEntries(Object.entries(changes).filter(([k]) => !money.includes(k))) as Partial<typeof changes>;
        // what the edit did to the money, a clearing by a new destination included, for the audit
        const applied = { ...facts, ...Object.fromEntries(MANURE_MONEY.filter((k) => (dto[k] ?? null) !== (before[k] ?? null)).map((k) => [k, dto[k] ?? null])) };
        await tx.manureRemoval.update({ where: { id }, data: { ...days(facts), ...manureColumns(dto) } });
        await recordChange(tx, ctx, "manureRemoval", id, dto);
        await audit(tx, ctx, { entity: "ManureRemoval", entityId: id, action: "update", before: overwritten(before, applied), after: applied, ...meta });
        return ok(undefined);
      },
    }),
    [M.editRodentCheck]: defineMutation({
      schema: EditRodentCheck,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, changes }, meta) {
        const row = await tx.rodentCheck.findFirst({ where: { id, organizationId: ctx.organizationId } });
        if (!row) return fail("NOT_FOUND");
        const before = rodentDto(row);
        const dto = { ...before, ...changes };
        const place = await placeOf(tx, ctx, dto);
        if (!place.ok) return place;
        await tx.rodentCheck.update({ where: { id }, data: days(changes) });
        await recordChange(tx, ctx, "rodentCheck", id, dto);
        await audit(tx, ctx, { entity: "RodentCheck", entityId: id, action: "update", before: overwritten(before, changes), after: changes, ...meta });
        return ok(undefined);
      },
    }),
    [M.editCleanoutStep]: defineMutation({
      schema: EditCleanoutStep,
      action: "biosecurity.record",
      async apply(tx, ctx, { id, changes }, meta) {
        const row = await tx.cleanoutStep.findFirst({ where: { id, cleanout: { organizationId: ctx.organizationId } } });
        if (!row) return fail("NOT_FOUND");
        const before = stepDto(row);
        const checked = checkStep([], { ...before, ...changes }); // its kind is unchanged: only the disinfectant is re-checked
        if (!checked.ok) return checked;
        await tx.cleanoutStep.update({ where: { id }, data: days(changes) });
        await recordChange(tx, ctx, "cleanout", row.cleanoutId, await cleanoutDto(tx, row.cleanoutId));
        await audit(tx, ctx, { entity: "CleanoutStep", entityId: id, action: "update", before: overwritten(before, changes), after: changes, ...meta });
        return ok(undefined);
      },
    }),
  },
  // No money in these logs, but a manure sale's (T135): every member sees them, without it.
  entities: {
    visit: (_ctx, data: VisitDto) => data,
    disposal: (_ctx, data: DisposalDto) => data,
    manureRemoval: (ctx, data: ManureRemovalDto) => withoutMoney(ctx, data, MANURE_MONEY),
    cleanout: (_ctx, data: CleanoutDto) => data,
    rodentCheck: (_ctx, data: RodentCheckDto) => data,
  },
};

/**
 * BS8: attaches the proof photo the upload route has just stored for this organisation, once. A proof is never
 * replaced: a new check gets a new photo.
 */
export async function attachRodentProof(ctx: TenantContext, checkId: string, fileId: string, inTx?: Tx): Promise<Result<void>> {
  if (!can(ctx, "biosecurity.record")) return fail("FORBIDDEN");
  const attach = async (tx: Tx) => {
    // Conditional update: of two uploads at once, only the first attaches (the row is locked by the first update).
    const { count } = await tx.rodentCheck.updateMany({ where: { id: checkId, organizationId: ctx.organizationId, proofFileId: null }, data: { proofFileId: fileId } });
    const row = await tx.rodentCheck.findFirst({ where: { id: checkId, organizationId: ctx.organizationId } });
    if (!row) return fail("NOT_FOUND");
    if (count === 0) return fail("PROOF_ALREADY_ATTACHED");
    await recordChange(tx, ctx, "rodentCheck", checkId, rodentDto(row));
    await audit(tx, ctx, { entity: "RodentCheck", entityId: checkId, action: "update", before: { proofFileId: null }, after: { proofFileId: fileId } });
    return ok(undefined);
  };
  return inTx ? attach(inTx) : db.$transaction(attach); // inTx: the upload's own transaction
}

/**
 * SPEC B6 "Reopening", chained in the app's sync registry before flock reopens a batch (flock can't read biosecurity):
 * refused once its house was cleaned out since it closed (BS4). Reads only.
 */
export async function checkReopenCleanout(tx: Tx, ctx: TenantContext, batchId: string): Promise<Result<void, "CLEANOUT_STARTED">> {
  const batch = await batchFacts(tx, ctx, batchId);
  if (!batch?.closedOn) return ok(undefined); // not found or not closed: flock refuses it
  const cleanouts = await tx.cleanout.findMany({ where: { organizationId: ctx.organizationId, houseId: batch.houseId }, select: { houseId: true, afterBatchId: true, startedOn: true } });
  const shown = cleanouts.map((c) => ({ ...c, startedOn: c.startedOn.toISOString().slice(0, 10) }));
  return cleanedOutSince(shown, { id: batchId, houseId: batch.houseId, closedOn: batch.closedOn }) ? fail("CLEANOUT_STARTED") : ok(undefined);
}

/**
 * For finance (SPEC-finance FN7, §9 "Manure sold (T135)"): manure removals recorded or changed after `after` (this
 * organisation's change-log version), oldest first, each with the money it was sold for, received at once (0: none, not
 * sold or not priced yet: finance posts nothing, or reverses what it had posted). `readTo`: the last version read.
 */
export async function manureSalesChangedSince(tx: Tx, ctx: TenantContext, after: bigint, limit = 500) {
  const changes = await tx.change.findMany({ where: { organizationId: ctx.organizationId, entity: "manureRemoval", version: { gt: after } }, orderBy: { version: "asc" }, take: limit });
  const items = changes.flatMap(({ version, data }) => {
    if (data === null) return []; // never deleted (D6)
    const r = data as unknown as ManureRemovalDto;
    return [{ version, id: r.id, day: r.day as FarmDay, amountCentimes: BigInt(r.amountCentimes ?? 0), method: r.paymentMethod ?? "cash", treasuryId: r.treasuryId ?? null }];
  });
  return { items, readTo: changes.at(-1)?.version ?? after };
}

// T135: two corrections of one removal wait for each other, so the money gate, the account check and the write see the same row
const lockManure = (tx: Tx, ctx: TenantContext, id: string) => tx.$executeRaw`SELECT 1 FROM "ManureRemoval" WHERE id = ${id}::uuid AND "organizationId" = ${ctx.organizationId}::uuid FOR UPDATE`;

/** For the app's sync registry (T132's account check on a correction): the removal's method and account; undefined: not this organisation's. */
export async function manurePayment(tx: Tx, ctx: TenantContext, id: string): Promise<{ paymentMethod: string | null; treasuryId: string | null } | undefined> {
  await lockManure(tx, ctx, id);
  return (await tx.manureRemoval.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { paymentMethod: true, treasuryId: true } })) ?? undefined;
}
