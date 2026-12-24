// SPEC-finance FN17, §9 FQ32. Pure: the part of a budget's planned sales that falls in a fiscal year.
import { mulDiv } from "./budget";

/**
 * FQ32 (the accountant's opinion of 2026-12-16): the part of `total` planned on days `from`..`to` (days since placement,
 * 0 = placement day), spread by `weights` as budgetCash spreads the sales: days clamped to 0..`lastDay`, the running
 * total rounded half up, so the parts of a split sum to `total`; no positive weight puts it all on `lastDay`.
 */
export function plannedBetween(total: bigint, weights: readonly [day: number, weight: bigint][], lastDay: number, from: number, to: number): bigint {
  const last = Math.max(0, lastDay);
  const kept = weights.filter(([, w]) => w > 0n).map(([d, w]): [number, bigint] => [Math.min(Math.max(d, 0), last), w]);
  const days = kept.length > 0 ? kept : [[last, 1n] as [number, bigint]];
  const sum = days.reduce((s, [, w]) => s + w, 0n);
  const upTo = (day: number) => mulDiv(total, days.reduce((s, [d, w]) => (d <= day ? s + w : s), 0n), sum);
  return from > to ? 0n : upTo(to) - upTo(from - 1);
}
