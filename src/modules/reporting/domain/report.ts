import type { FarmDay } from "@/lib/kernel/farm-day";
import { divHalfUp } from "@/lib/kernel/money";
import { batchKpis, birdsPlaced, birdsStarted, shownFcrEpef, versusStandard, type BatchDto, type DailyEntryDto, type SoldBirdsDto, type WeighingDto } from "@/modules/flock/shared";
import type { TreatmentDto, VaccinationDto } from "@/modules/health/shared";

// SPEC-m2-compliance RP3 (SCOPE §13): the batch report. KPIs and health from the phone's records with flock's own
// formulas, money from finance's batch result (FN13) as the server computed it, so it always equals /results.

/** Finance's result of one batch, centimes as strings (it crosses from the server page to the phone's screen). */
export type ResultRow = {
  id: string;
  salesCentimes: string;
  costCentimes: string;
  marginCentimes: string;
  soldGrams: number;
  costPerKgCentimes: string | null;
  marginPerKgCentimes: string | null;
  marginPermille: string | null;
};

type Input = {
  batch: BatchDto;
  today: FarmDay;
  batches: BatchDto[];
  entries: DailyEntryDto[];
  weighings: WeighingDto[];
  sold: SoldBirdsDto[];
  vaccinations: VaccinationDto[];
  treatments: TreatmentDto[];
  results: ResultRow[] | null; // null: the viewer may not see money
  /** The strain's standard body weight at an age (reference-data's standardAt on the batch's curve); null: no curve. */
  standardAt: ((ageDays: number) => { bodyWeightGrams: number } | null) | null;
};

function figures(b: BatchDto, i: Pick<Input, "entries" | "weighings" | "sold" | "today">) {
  const entries = i.entries.filter((e) => e.batchId === b.id);
  const sold = i.sold.filter((s) => s.batchId === b.id);
  // The batch screen's inputs (SPEC-m3 B7, B10), so mortality, EPEF and age read the same here.
  const started = { placedOn: b.placedOn as FarmDay, birdsStarted: birdsStarted(b), dayOldWeightGrams: b.dayOldWeightGrams, ageAtPlacementDays: b.ageAtPlacementDays };
  const k = batchKpis(started, entries, i.weighings.filter((w) => w.batchId === b.id), (b.closedOn ?? i.today) as FarmDay, sold);
  const feedGrams = entries.reduce((n, e) => n + (e.feed?.grams ?? 0), 0);
  const soldGrams = sold.reduce((n, s) => n + s.liveWeightGrams, 0);
  return {
    ...k,
    placed: birdsPlaced(b), // billed + free supplement (SPEC-m3 B10), as the register's art. 3
    freeChicks: b.freeChicks ?? 0,
    dead: entries.reduce((n, e) => n + e.dead + e.culled, 0),
    sold: sold.reduce((n, s) => n + s.birds, 0),
    soldGrams,
    feedGrams,
    // A closed batch: feed over the live weight that left (all of it was sold), as the batch screen and /compare.
    // Open: the estimate at the latest weighing.
    ...shownFcrEpef({ ...started, status: b.status, closedOn: b.closedOn }, k.weighed, entries, sold),
  };
}

/**
 * RP3 "sales (birds, kg, average price)" (T138): finance's sales of the batch ÷ the kg sold, centimes half up, as FN13's
 * price per kg on /results. Null without the money right (no result), with no kg sold, or for a laying flock, whose
 * sales hold its eggs (decided default, to review).
 */
function salePricePerKg(batch: BatchDto, r: ResultRow | null): string | null {
  if (!r || r.soldGrams <= 0 || batch.species === "layer") return null;
  return String(divHalfUp(BigInt(r.salesCentimes) * 1000n, BigInt(r.soldGrams)));
}

export function buildBatchReport(i: Input) {
  const { batch } = i;
  const result = (id: string) => i.results?.find((r) => r.id === id) ?? null;
  const vaccinations = i.vaccinations.filter((v) => v.batchId === batch.id);
  const treatments = i.treatments.filter((t) => t.batchId === batch.id);
  const kpis = figures(batch, i);
  const w = kpis.weighed;
  const standard = w && i.standardAt?.(w.ageDays);
  return {
    kpis,
    // RP3: the latest weighing against the strain's standard at its age; nothing without a curve (OQ5), never invented.
    // A closed batch shows the average sold instead (shownFcrEpef), so no weighing to compare.
    standard: w && standard && batch.status !== "closed" ? { bodyWeightGrams: standard.bodyWeightGrams, gapPercent: versusStandard(w.averageGrams, standard.bodyWeightGrams) } : null,
    health: {
      vaccinesDone: vaccinations.filter((v) => v.done).length,
      vaccinesPlanned: vaccinations.length,
      treatments: treatments.length,
      lastWithdrawalEnd: treatments.map((t) => t.withdrawalEndsOn).sort().at(-1) ?? null,
    },
    money: result(batch.id),
    salePricePerKgCentimes: salePricePerKg(batch, result(batch.id)),
    // FN13's comparison: this batch and the same farm's earlier closed ones of its production type (as D2), newest first.
    comparison: i.batches
      .filter((b) => b.farmId === batch.farmId && b.species === batch.species && b.placedOn <= batch.placedOn && (b.id === batch.id || b.status === "closed"))
      .sort((x, y) => y.placedOn.localeCompare(x.placedOn))
      .map((b) => {
        const f = figures(b, i);
        const r = result(b.id);
        return { id: b.id, placedOn: b.placedOn, mortalityPercent: f.mortalityPercent, fcr: f.fcr, costPerKgCentimes: r?.costPerKgCentimes ?? null, marginPerKgCentimes: r?.marginPerKgCentimes ?? null };
      }),
  };
}

export type BatchReport = ReturnType<typeof buildBatchReport>;
