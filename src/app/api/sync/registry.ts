import type { z } from "zod";
import type { Tx } from "@/lib/db";
import type { TenantContext } from "@/lib/tenant";
import { defineMutation, Rejection, type MutationHandler, type SyncRegistry } from "@/lib/sync/server";
import { PULL_VIEWS } from "@/lib/sync/views";
import { eggsSync } from "@/modules/eggs";
import { biosecuritySync, checkReopenCleanout, manurePayment } from "@/modules/biosecurity";
import { BIOSECURITY_MUTATIONS as B } from "@/modules/biosecurity/schema";
import { documentsSync } from "@/modules/documents";
import { farmRegistrySync } from "@/modules/farm-registry";
import { checkTreasuryChoice, financeSync, reopenBatchBooks, treasuryKindOfMethod } from "@/modules/finance";
import { climateSync } from "@/modules/climate";
import { flockSync } from "@/modules/flock";
import { FLOCK_MUTATIONS, type CorrectPlacement, type ReopenBatch } from "@/modules/flock/schema";
import { healthSync, moveWithPlacement } from "@/modules/health";
import { inventorySync } from "@/modules/inventory";
import { INVENTORY_MUTATIONS as I } from "@/modules/inventory/schema";
import { marketPricesSync } from "@/modules/market-prices";
import { notificationsSync } from "@/modules/notifications";
import { planningSync } from "@/modules/planning";
import { referenceDataSync } from "@/modules/reference-data";
import { findSale, salesSync } from "@/modules/sales";
import { SALES_MUTATIONS as S } from "@/modules/sales/schema";
import { workforceSync } from "@/modules/workforce";
import { WORKFORCE_MUTATIONS as W } from "@/modules/workforce/schema";

// Every offline mutation and synced entity, from the modules' index.ts.
const modules: SyncRegistry[] = [farmRegistrySync, referenceDataSync, notificationsSync, inventorySync, flockSync, eggsSync, healthSync, salesSync, financeSync, workforceSync, climateSync, marketPricesSync, planningSync, biosecuritySync, documentsSync];

// SPEC B1: a corrected placement day moves the batch's vaccination plan, in the same transaction. Flock may not call
// health (CAPABILITY-MAP.md), so the two are chained here. Health refuses a day after its first record once flock has
// written: thrown, so the whole correction rolls back and is recorded as rejected.
const correct = flockSync.mutations[FLOCK_MUTATIONS.correctPlacement] as unknown as MutationHandler<z.infer<typeof CorrectPlacement>>;
const correctPlacement = defineMutation({
  ...correct,
  async apply(tx, ctx, cmd, meta) {
    const corrected = await correct.apply(tx, ctx, cmd, meta);
    if (!corrected.ok || cmd.changes.placedOn === undefined) return corrected;
    const moved = await moveWithPlacement(tx, ctx, cmd.batchId, meta);
    if (!moved.ok) throw new Rejection(moved.error);
    return moved;
  },
});

// SPEC B6 "Reopening", in one transaction: biosecurity refuses a house cleaned out since the closing (it only reads),
// finance refuses a closing in a locked month or a closed year and releases the frozen shares, then flock reopens the
// batch. Flock may call neither, so they are chained here; a refusal of flock's after finance has written is thrown,
// so nothing of it is kept.
const reopen = flockSync.mutations[FLOCK_MUTATIONS.reopenBatch] as unknown as MutationHandler<z.infer<typeof ReopenBatch>>;
const reopenBatch = defineMutation({
  ...reopen,
  async apply(tx, ctx, cmd, meta) {
    const cleaned = await checkReopenCleanout(tx, ctx, cmd.batchId);
    if (!cleaned.ok) return cleaned; // nothing written yet
    const books = await reopenBatchBooks(tx, ctx, cmd.batchId, meta);
    if (!books.ok) return books;
    const reopened = await reopen.apply(tx, ctx, cmd, meta);
    if (!reopened.ok) throw new Rejection(reopened.error);
    return reopened;
  },
});

// SPEC-finance §9 "Cash box or bank account on the forms" (T132): a sale, purchase or payment names the cash box or bank
// account its money went through. Sales, inventory and workforce can't see finance, so finance checks the account here
// first, in the same transaction: refused, nothing is written. `kindOf`: the kind the payment method moves, or
// undefined to leave the refusal to the module (a sale that isn't there). `idOf`: where the command carries the account.
type Kind = ReturnType<typeof treasuryKindOfMethod> | undefined;
type Id = string | null | undefined;
const withTreasury = <P extends object>(
  handler: MutationHandler<never>,
  kindOf: (tx: Tx, ctx: TenantContext, cmd: P) => Kind | Promise<Kind>,
  idOf: (cmd: P, tx: Tx, ctx: TenantContext) => Id | Promise<Id> = (cmd) => (cmd as { treasuryId?: string | null }).treasuryId,
) => {
  const inner = handler as unknown as MutationHandler<P>;
  return defineMutation({
    ...inner,
    async apply(tx, ctx, cmd, meta) {
      const treasuryId = await idOf(cmd, tx, ctx);
      const kind = treasuryId ? await kindOf(tx, ctx, cmd) : undefined;
      if (treasuryId && kind !== undefined) {
        const checked = await checkTreasuryChoice(tx, ctx, treasuryId, kind);
        if (!checked.ok) return checked;
      }
      return inner.apply(tx, ctx, cmd, meta);
    },
  });
};
type Method = { treasuryId?: string | null; paymentMethod?: string; method?: string; paidMethod?: string; paidFrom?: string };
const received = (_tx: Tx, _ctx: TenantContext, c: Method) => treasuryKindOfMethod(c.paymentMethod ?? c.method ?? "");
const paidOut = (_tx: Tx, _ctx: TenantContext, c: Method) => treasuryKindOfMethod(c.paidMethod ?? c.method ?? c.paidFrom ?? "", true);
type ManureEdit = { id: string; changes: { paymentMethod?: string | null; treasuryId?: string | null } };
const manurePaymentAfter = async (tx: Tx, ctx: TenantContext, { id, changes }: ManureEdit) => {
  if (changes.paymentMethod === undefined && changes.treasuryId === undefined) return undefined; // the money's account untouched
  const stored = await manurePayment(tx, ctx, id);
  return stored && {
    paymentMethod: changes.paymentMethod === undefined ? stored.paymentMethod : changes.paymentMethod,
    treasuryId: changes.treasuryId === undefined ? stored.treasuryId : changes.treasuryId,
  };
};
const treasuryChosen = {
  [S.recordSale]: withTreasury(salesSync.mutations[S.recordSale], received),
  [S.recordEggSale]: withTreasury(salesSync.mutations[S.recordEggSale], received),
  [S.recordHeadSale]: withTreasury(salesSync.mutations[S.recordHeadSale], received),
  [S.recordPayment]: withTreasury(salesSync.mutations[S.recordPayment], received),
  [S.correctSale]: withTreasury(salesSync.mutations[S.correctSale], async (tx, ctx, c: { saleId: string; treasuryId?: string | null }) => {
    const sale = await findSale(tx, ctx, c.saleId);
    return sale ? treasuryKindOfMethod(sale.paymentMethod) : undefined;
  }),
  [I.recordPurchase]: withTreasury(inventorySync.mutations[I.recordPurchase], paidOut),
  [I.recordSupplierPayment]: withTreasury(inventorySync.mutations[I.recordSupplierPayment], paidOut),
  [W.payWages]: withTreasury(workforceSync.mutations[W.payWages], paidOut), // cash or bank: as paid out
  // T135: a manure sale's money, received at once
  [B.recordManure]: withTreasury(biosecuritySync.mutations[B.recordManure], received),
  // a correction of the method or of the account: the account the removal will have, against the method it will have
  [B.editManure]: withTreasury(
    biosecuritySync.mutations[B.editManure],
    async (tx, ctx, c: ManureEdit) => {
      const after = await manurePaymentAfter(tx, ctx, c);
      return after && treasuryKindOfMethod(after.paymentMethod ?? "");
    },
    async (c, tx, ctx) => (await manurePaymentAfter(tx, ctx, c))?.treasuryId,
  ),
};

export const registry: SyncRegistry = {
  mutations: { ...Object.assign({}, ...modules.map((m) => m.mutations)), [FLOCK_MUTATIONS.correctPlacement]: correctPlacement, [FLOCK_MUTATIONS.reopenBatch]: reopenBatch, ...treasuryChosen },
  entities: Object.assign({}, ...modules.map((m) => m.entities)),
  views: PULL_VIEWS, // SPEC-m5 PA4, PA5 (ADR-013)
};
