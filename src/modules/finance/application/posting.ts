import { cache } from "react";
import { v7 as uuidv7 } from "uuid";
import { db, SYNC_TX, type Tx } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { FarmDay } from "@/lib/kernel/farm-day";
import type { TenantContext } from "@/lib/tenant";
import { manureSalesChangedSince } from "@/modules/biosecurity";
import { listLegalEntities, type LegalEntityDto } from "@/modules/farm-registry";
import { batchPlaces, placementsChangedSince } from "@/modules/flock";
import { issuedDebitsChangedSince, purchasesChangedSince, supplierPaymentsChangedSince } from "@/modules/inventory";
import { instrumentStepsChangedSince, paymentsChangedSince, salesChangedSince } from "@/modules/sales";
import { advancesChangedSince, payMonthsChangedSince, payPaymentsChangedSince } from "@/modules/workforce";
import { monthPeriod } from "@/modules/finance/domain/batch";
import { postUnpostedAssets } from "@/modules/finance/application/assets";
import { freezeClosedBatches } from "@/modules/finance/application/batch-results";
import { layEvents, postCulls } from "@/modules/finance/application/hens";
import { deliveryPayments } from "@/modules/finance/application/placements";
import { alertThresholdOnce } from "@/modules/finance/application/threshold";
import { openBooks, postEntry } from "@/modules/finance/application/ledger";
import { overridesFor } from "@/modules/finance/application/overrides";
import { chartOf } from "@/modules/finance/domain/chart";
import { hensMethodOf } from "@/modules/finance/domain/hens";
import { firstOpenMonth, monthOf, reversalOf } from "@/modules/finance/domain/entry";
import { inChart, postingOf, samePosting, type FarmEvent } from "@/modules/finance/domain/posting";
import { firstPostedAt, lockCursor, moveCursor, pendingOrganizations, standingEntryFor } from "@/modules/finance/infrastructure/ledger";

// voided: a record cancelled at its source (SPEC-finance §9 "Cancelled records"), by id: its standing entry is reversed.
type Change = { version: bigint; event: FarmEvent } | { version: bigint; voided: string };
// readTo: the last version the module's read took, past the changes it drops (§9 "Postings catch up"): the cursor moves there
type Read = { changes: Change[]; readTo: bigint };
type Source = { name: string; module: string; entity: string; read: (tx: Tx, ctx: TenantContext, after: bigint, entity: LegalEntityDto) => Promise<Read> };
const mapRead = <T>(read: { items: T[]; readTo: bigint }, change: (item: T) => Change): Read => ({ changes: read.items.map(change), readTo: read.readTo });

// Changes posted per transaction, well under SYNC_TX's 15 s behind a pooler (~10 queries each); up to PAGES pages per
// source and run, so a run still takes up to 500 changes of a source, as before pages, and a backlog drains over runs.
const PAGE = 100;
const PAGES = 5;

const SOURCES: Source[] = [
  {
    name: "inventory.purchase",
    module: "inventory",
    entity: "purchase", // what its read takes from the change log
    read: async (tx, ctx, after) =>
      mapRead(await purchasesChangedSince(tx, ctx, after, PAGE), (p) => ("voided" in p ? p : {
        version: p.version,
        event: { type: "purchase", id: p.id, day: p.day, itemKind: p.itemKind, amount: p.amountCentimes, paid: p.paidCentimes, vat: p.vatCentimes, method: p.paidMethod, treasuryId: p.treasuryId },
      })),
  },
  {
    name: "inventory.supplierPayment",
    module: "inventory",
    entity: "supplierPayment",
    read: async (tx, ctx, after) =>
      mapRead(await supplierPaymentsChangedSince(tx, ctx, after, PAGE), (p) => ({
        version: p.version,
        event: { type: "supplierPayment", id: p.id, day: p.day as FarmDay, amount: BigInt(p.amountCentimes), method: p.method, treasuryId: p.treasuryId },
      })),
  },
  {
    name: "inventory.issuedDebit",
    module: "inventory",
    entity: "issuedDebit",
    read: async (tx, ctx, after) =>
      mapRead(await issuedDebitsChangedSince(tx, ctx, after, PAGE), (d) => ({ version: d.version, event: { type: "issuedDebit", id: d.id, day: d.day, amount: d.amountCentimes, kind: d.kind } })),
  },
  {
    name: "flock.placement",
    module: "flock",
    entity: "batch",
    read: async (tx, ctx, after) =>
      mapRead(await placementsChangedSince(tx, ctx, after, PAGE), (b) => ({
        version: b.version,
        event: { type: "chicks", id: b.id, day: b.placedOn, amount: b.chicksCentimes, vat: b.vatCentimes, layers: b.species === "layer" && !b.fromBatchId }, // FC6: point-of-lay hens
      })),
  },
  {
    // §9 "Chicks paid on delivery": after flock.placement, whose purchase it pays (source `placement:<batch>:pay:delivery`)
    name: "flock.paidOnDelivery",
    module: "finance",
    entity: "batch",
    read: async (tx, ctx, after) => {
      const { items, readTo } = await placementsChangedSince(tx, ctx, after, PAGE);
      return { changes: await deliveryPayments(tx, ctx, items), readTo };
    },
  },
  {
    // FC6 classic (T115): the transfer to lay (SPEC-m3 B13), once per layer batch, source `lay:<batch>`
    name: "flock.transfer",
    module: "flock",
    entity: "batch",
    read: async (tx, ctx, after, entity) => {
      const { items, readTo } = await placementsChangedSince(tx, ctx, after, PAGE);
      return { changes: await layEvents(tx, ctx, entity, items), readTo };
    },
  },
  {
    name: "sales.sale",
    module: "sales",
    entity: "sale",
    read: async (tx, ctx, after, entity) => {
      const read = await salesChangedSince(tx, ctx, after, PAGE);
      const batches = await batchPlaces(tx, ctx, [...new Set(read.items.flatMap((s) => ("voided" in s ? [] : [s.batchId])))]); // FC6: culled hens of a laying flock
      return mapRead(read, (s) => ("voided" in s ? s : {
        version: s.version,
        event: s.takenBy
          ? { type: "consumption", id: s.id, day: s.day, amount: s.amountCentimes, takenBy: s.takenBy, individual: entity.form === "individual" } // FC7
          : { type: "sale", id: s.id, day: s.day, amount: s.amountCentimes, paid: s.paidCentimes, method: s.method, kind: s.kind, vat: s.vatCentimes, layers: batches.get(s.batchId)?.species === "layer", treasuryId: s.treasuryId },
      }));
    },
  },
  {
    name: "sales.payment",
    module: "sales",
    entity: "buyerPayment",
    read: async (tx, ctx, after) =>
      mapRead(await paymentsChangedSince(tx, ctx, after, PAGE), (p) => ({
        version: p.version,
        event: { type: "receipt", id: p.id, day: p.day, amount: p.amountCentimes, method: p.method, treasuryId: p.treasuryId },
      })),
  },
  {
    name: "sales.instrument",
    module: "sales",
    entity: "instrumentStatus",
    read: async (tx, ctx, after) =>
      mapRead(await instrumentStepsChangedSince(tx, ctx, after, PAGE), (i) => ({
        version: i.version,
        event: { type: "instrument", id: i.id, day: i.day, amount: i.amountCentimes, kind: i.kind, from: i.from, to: i.to },
      })),
  },
  {
    // SPEC-m2-compliance BS7, §9 "Manure sold (T135)", ADR-017: a removal sold with its money; none (0) posts nothing
    name: "biosecurity.manureSale",
    module: "biosecurity",
    entity: "manureRemoval",
    read: async (tx, ctx, after) =>
      mapRead(await manureSalesChangedSince(tx, ctx, after, PAGE), (r) => ({ version: r.version, event: { type: "manureSale", id: r.id, day: r.day, amount: r.amountCentimes, method: r.method, treasuryId: r.treasuryId } })),
  },
  {
    name: "workforce.advance",
    module: "workforce",
    entity: "advance",
    read: async (tx, ctx, after) =>
      mapRead(await advancesChangedSince(tx, ctx, after, PAGE), (a) => ({ version: a.version, event: { type: "advance", id: a.id, day: a.day as FarmDay, amount: BigInt(a.amountCentimes) } })),
  },
  {
    name: "workforce.payPayment",
    module: "workforce",
    entity: "payPayment",
    read: async (tx, ctx, after) =>
      mapRead(await payPaymentsChangedSince(tx, ctx, after, PAGE), (p) => ({ version: p.version, event: { type: "wagesPaid", id: p.id, day: p.day as FarmDay, amount: BigInt(p.netCentimes), from: p.paidFrom, treasuryId: p.treasuryId } })),
  },
  {
    name: "workforce.payMonth",
    module: "workforce",
    entity: "payMonth",
    read: async (tx, ctx, after) =>
      mapRead(await payMonthsChangedSince(tx, ctx, after, PAGE), (p) => ({
        version: p.version,
        event: {
          type: "pay",
          id: p.id,
          day: monthPeriod(p.month).to as FarmDay, // the month's last day
          gross: p.grossCentimes,
          advances: p.advancesCentimes,
          employeeContribution: p.employeeContributionCentimes,
          employerContribution: p.employerContributionCentimes,
          net: p.netCentimes,
        },
      })),
  },
];

/**
 * SPEC-finance FN7: posts the farm events recorded since each source's cursor, on the server only. Idempotent: a
 * replay finds the cursor moved and the source key taken. A newer version of a record that changes its entry gets a
 * reversal and a new entry; one that doesn't (a batch closing) posts nothing. A locked month sends the entry to the
 * first open month (FN5). Then the assets registered before they posted (FQ27, `postUnpostedAssets`). Runs after
 * each sync push (api/sync/push), from the scheduler and before a read of the books (§9 "Postings catch up"). Two runs
 * at once are safe: each source's cursor row stays locked until its transaction commits, so the second waits, then
 * reads past the moved cursor. Each page of a source is its own transaction, its cursor moved at its commit. Returns
 * the entries posted.
 */
export async function postPending(pusher: TenantContext): Promise<number> {
  // Most pushes (a daily entry) change nothing the books read: one query, not a transaction per source. A batch's
  // closing is a pending `batch` change, so freezeClosedBatches below still runs for it.
  if ((await pendingOrganizations(db, SOURCES, 1, pusher.organizationId)).length === 0) return 0;
  // ponytail: one legal entity per organisation in M1 (onboarding); farms get their entity when there are several.
  const [entity] = await listLegalEntities(pusher);
  if (!entity) return 0;
  // Posting is the server's own work, whoever pushed: what it reads was already authorised when it was recorded
  // (purchases need stock.manage, placements flock.manage), and a worker's push must not hold postings back.
  const ctx: TenantContext = { ...pusher, role: "owner" };
  let posted = 0;
  for (const source of SOURCES) {
    for (let page = 0, more = true; more && page < PAGES; page++) {
      const run = await db.$transaction(async (tx) => {
        const after = await lockCursor(tx, ctx, source.name);
        const { changes, readTo } = await source.read(tx, ctx, after, entity);
        if (changes.length === 0) {
          if (readTo > after) await moveCursor(tx, ctx, source.name, readTo); // only changes the read drops: none pending any more
          return { n: 0, more: false };
        }
        // Read once for the page, not per entry: the entity row-locked first, so the locked months hold till the commit
        const books = await openBooks(tx, ctx, entity.id);
        if (!books) throw new Error(`${source.name}: legal entity ${entity.id} not found`);
        const chart = chartOf(books.accounts, entity.accountingProfile.base, entity.accountingProfile.overlays);
        const everything = chartOf(books.accounts, "cgnc", ["pca"]);
        const { locked } = books;
        const override = await overridesFor(tx, ctx, entity, chart);
        const classicHens = hensMethodOf(entity.accountingProfile, entity.hensMethod) === "classic"; // FC6
        const openDay = (day: FarmDay) => (locked.has(monthOf(day)) ? (`${firstOpenMonth(monthOf(day), locked)}-01` as FarmDay) : day);

        let n = 0;
        const post = async (e: Parameters<typeof postEntry>[2]) => {
          const r = await postEntry(tx, ctx, e, books);
          if (!r.ok) throw new Error(`${source.name} ${e.id}: ${r.error}`); // a rule or seed bug: retried at the next run
          n++;
        };
        for (const change of changes) {
          if ("voided" in change) {
            const standing = await standingEntryFor(tx, ctx, source.module, change.voided);
            if (standing) await post({ id: uuidv7(), legalEntityId: entity.id, journal: standing.journal, day: openDay(standing.day), ownDay: standing.day, label: "Annulation", reversesId: standing.id, lines: reversalOf(standing.lines) });
            continue;
          }
          const { version, event } = change;
          // FC7: a home consumption still « à valoriser » (FQ31, worth 0) posts nothing, and is listed on /books instead
          const rule = postingOf(event, entity.vatRegistered, classicHens);
          // FN8: the owner's overrides in force when the source was first posted (a new source: today's)
          const overridden = rule && override ? override(rule, await firstPostedAt(tx, ctx, source.module, event.id)) : rule;
          const posting = overridden && inChart(overridden, everything, chart);
          if (rule && !posting) throw new Error(`${source.name} ${event.id}: an account has no home in this chart`);
          const day = openDay(event.day);
          const standing = await standingEntryFor(tx, ctx, source.module, event.id);
          if (standing && posting && samePosting(standing, { day, lines: posting.lines })) continue;
          if (standing) {
            await post({ id: uuidv7(), legalEntityId: entity.id, journal: standing.journal, day, ownDay: standing.day, label: "Annulation", reversesId: standing.id, lines: reversalOf(standing.lines) });
          }
          if (posting) {
            const key = { module: source.module, id: event.id, version: Number(version) };
            await post({ id: uuidv7(), legalEntityId: entity.id, journal: posting.journal, day, ownDay: event.day, label: posting.label, reversesId: null, lines: posting.lines, source: key });
          }
        }
        await moveCursor(tx, ctx, source.name, readTo);
        // a full page: more may be pending. A page its read thinned (dropped changes) stops here: the next run goes on.
        return { n, more: changes.length >= PAGE };
      }, SYNC_TX);
      posted += run.n;
      more = run.more;
    }
  }
  posted += await postUnpostedAssets(ctx, entity); // FQ27: a cash_book entity's assets registered before they posted
  await freezeClosedBatches(ctx); // FN14: a batch that closed in this push gets its allocation frozen
  if (hensMethodOf(entity.accountingProfile, entity.hensMethod) === "classic") posted += await db.$transaction((tx) => postCulls(tx, ctx, entity.id), SYNC_TX); // FC6: culls on their day (T125)
  if (posted > 0) await alertThresholdOnce(ctx); // FN17: the 90 % notification, once a fiscal year
  return posted;
}

// Not a member: the nil id the reminders notify with, as the scheduler's entries' createdBy.
const SCHEDULER = "00000000-0000-0000-0000-000000000000";

/**
 * §9 "Postings catch up", from the host's scheduler (api/push/dispatch, every minute): posts what is pending for up to
 * `limit` organisations, each on its own so one failure holds no other back. Returns the entries posted.
 */
export async function postAllPending(limit = 10): Promise<number> {
  const organizations = await pendingOrganizations(db, SOURCES, limit);
  let posted = 0;
  let failed = 0;
  for (const organizationId of organizations) {
    try {
      posted += await postPending({ organizationId, userId: SCHEDULER, role: "owner" });
    } catch (error) {
      failed++;
      console.error("[finance] posting failed", organizationId, error);
    }
  }
  if (failed > 0) console.error(`[finance] posting failed for ${failed} of ${organizations.length} organisations`);
  return posted;
}

/**
 * §9 "Postings catch up": a read of the books posts what is pending first; a page running several reads at once calls
 * it once before them. Never throws: on failure it logs, and the reads show what is posted. Once per page render
 * (React `cache`, by the ctx object): the page's own call and its reads' calls share it; outside a render it always runs.
 */
export const catchUpBooks = cache(async (ctx: TenantContext): Promise<void> => {
  if (!can(ctx, "money.read")) return; // the reads refuse anyway
  try {
    await postPending(ctx); // nothing pending: one query
  } catch (error) {
    console.error("[finance] posting failed", error);
  }
});
