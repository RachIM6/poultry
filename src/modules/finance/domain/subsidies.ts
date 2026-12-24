import { addFarmDays, type FarmDay } from "@/lib/kernel/farm-day";
import { divHalfUp } from "@/lib/kernel/money";
import { fail, ok, type Result } from "@/lib/kernel/result";
import { ASSET_ACCOUNTS, straightLine, type AssetCategory, type DepreciableAsset } from "@/modules/finance/domain/assets";
import { fiscalYearOf } from "@/modules/finance/domain/entry";
import type { Posting } from "@/modules/finance/domain/posting";

// SPEC-finance FC2 (T106), pure: an investment subsidy, its receipt and its release, at the depreciation rate of its
// depreciable assets and over the inalienable years of its land (FQ17).

export const SUBSIDIES_RECEIVED = "1311"; // Subventions d'investissement reçues
export const SUBSIDIES_RELEASED = "1319"; // Subventions d'investissement inscrites au compte de produits et charges
export const SUBSIDY_RELEASE = "7577"; // Reprises sur subventions d'investissement de l'exercice
/** FQ17 (the accountant's opinion of 2026-12-16; PCA p. 100): 3451 is subdivided (FN4; CGNC scan p. 279). */
export const SUBSIDY_RECEIVABLE = "34511"; // Subventions d'investissement à recevoir
const BANK = "5141";
/** FQ17, PCA p. 75: without an inalienability clause in the contract, land's share is released a tenth a year. */
export const LAND_RELEASE_YEARS = 10;

/**
 * What the release needs: the amount, the day it is credited to 1311 (`receivedOn`: the grant day, FQ17, which is the
 * receipt day when received at once), the register's assets it finances and, for its land, the years the contract makes
 * the land inalienable (null: no clause, `LAND_RELEASE_YEARS`). `releasedAtDisposal` (FQ28): what the disposal of that
 * asset released on its day, the close run leaving it out.
 */
export type Subsidy = { amount: bigint; receivedOn: FarmDay; inalienableYears: number | null; assets: readonly (DepreciableAsset & { category: AssetCategory; releasedAtDisposal?: bigint })[] };
type FiscalYear = { from: FarmDay; to: FarmDay };

export type SubsidyError = "INVALID_INPUT" | "SUBSIDY_NO_ASSET";

const isLand = (a: Subsidy["assets"][number]) => ASSET_ACCOUNTS[a.category].depreciation === null;

/**
 * FQ17: a subsidy finances at least one asset, with a cost to share it by; its depreciable assets, if any, have a base
 * to release their share over. Land is accepted: PCA p. 75 gives its release rule.
 */
export function checkSubsidy(assets: Subsidy["assets"]): Result<void, SubsidyError> {
  const depreciable = assets.filter((a) => !isLand(a));
  if (assets.reduce((s, a) => s + a.cost, 0n) <= 0n) return fail("SUBSIDY_NO_ASSET");
  if (depreciable.length > 0 && depreciable.reduce((s, a) => s + a.cost - a.residual, 0n) <= 0n) return fail("SUBSIDY_NO_ASSET");
  return ok(undefined);
}

/** The fiscal years from the one starting on `from` to the one starting on `to`, both fiscal-year starts. */
const yearsBetween = (from: FarmDay, to: FarmDay) => Number(to.slice(0, 4)) - Number(from.slice(0, 4));

/**
 * FC2, FQ17, §7 `subsidyRelease`: released to date at the end of the fiscal years ending on or before `end`.
 * - The subsidy is shared by the assets' costs: each land its part (half up on the running total of costs, so the
 *   parts add up to the subsidy), the depreciable assets the rest. Without land, the rest is the whole subsidy.
 * - The depreciable share (PCA p. 75, "proportionnelle à la quote-part des immobilisations amortissables") × Σ
 *   cumulative depreciation of its assets ÷ Σ their depreciable bases, half up once per cumulative figure, so the
 *   releases add up to it once the assets are depreciated.
 * - A land's part (PCA p. 75): ÷ the inalienable years (else ÷ 10) each fiscal year from the one the subsidy is
 *   credited to 1311 in, half up, the last year taking what is left.
 * - FQ28 (the accountant's opinion of 2026-12-16): an asset disposed of on or before `disposedBy` counts as fully
 *   released, a depreciable one with its whole base, a land with its whole part.
 * - Before the subsidy's first fiscal year, an asset not disposed of releases nothing (`disposalRelease`).
 */
function releasedTo(s: Subsidy, fiscalYearStartMonth: number, end: FarmDay, disposedBy: FarmDay = end): bigint {
  const total = s.assets.reduce((sum, a) => sum + a.cost, 0n);
  if (total <= 0n) return 0n;
  const first = fiscalYearOf(s.receivedOn, fiscalYearStartMonth).from;
  const years = BigInt(s.inalienableYears ?? LAND_RELEASE_YEARS);
  const gone = (a: Subsidy["assets"][number]) => a.disposedOn !== null && a.disposedOn <= disposedBy;
  let released = 0n;
  let landCost = 0n;
  let landShare = 0n;
  for (const a of s.assets.filter(isLand)) {
    landCost += a.cost;
    const part = divHalfUp(s.amount * landCost, total) - landShare;
    landShare += part;
    const held = BigInt(yearsBetween(first, fiscalYearOf(end, fiscalYearStartMonth).from) + 1);
    const each = divHalfUp(part, years);
    released += gone(a) || held >= years || held * each > part ? part : held <= 0n ? 0n : held * each;
  }
  let accumulated = 0n;
  let base = 0n;
  for (const a of s.assets.filter((x) => !isLand(x))) {
    base += a.cost - a.residual;
    if (gone(a)) accumulated += a.cost - a.residual;
    else if (end >= first) accumulated += straightLine(a, fiscalYearStartMonth).filter((y) => y.to <= end).at(-1)?.accumulated ?? a.opening?.accumulated ?? 0n;
  }
  return released + (base > 0n ? divHalfUp((s.amount - landShare) * accumulated, base) : 0n);
}

/**
 * FC2: the fiscal year's release, released to date at its end − what was released before. Nothing before the year it
 * is credited to 1311 in (granted, T122); that year releases what the assets' depreciation so far already earned, and
 * its land's first part. A disposal's share counts in its year (FQ28): released on its day, the close leaving it out.
 */
export function subsidyRelease(s: Subsidy, year: FiscalYear, fiscalYearStartMonth: number): bigint {
  if (s.receivedOn > year.to) return 0n;
  const before = s.receivedOn < year.from ? releasedTo(s, fiscalYearStartMonth, addFarmDays(year.from, -1)) : 0n;
  return releasedTo(s, fiscalYearStartMonth, year.to) - before;
}

export type ReleaseYear = FiscalYear & { release: bigint; released: bigint };

/** FC2 screen: the release by fiscal year (closes and disposals), from the year credited to 1311 to the last year its assets are depreciated, disposed of or its land released in. */
export function releaseSchedule(s: Subsidy, fiscalYearStartMonth: number): ReleaseYear[] {
  const first = fiscalYearOf(s.receivedOn, fiscalYearStartMonth);
  const years = new Map([[first.from, first]]);
  for (const a of s.assets) for (const y of straightLine(a, fiscalYearStartMonth)) if (y.from > first.from) years.set(y.from, { from: y.from, to: y.to });
  for (const a of s.assets) if (a.disposedOn && a.disposedOn > first.to) years.set(fiscalYearOf(a.disposedOn, fiscalYearStartMonth).from, fiscalYearOf(a.disposedOn, fiscalYearStartMonth)); // FQ28: its rest
  if (s.assets.some(isLand))
    for (let k = 1; k < (s.inalienableYears ?? LAND_RELEASE_YEARS); k++) {
      const y = fiscalYearOf(`${Number(first.from.slice(0, 4)) + k}${first.from.slice(4)}` as FarmDay, fiscalYearStartMonth);
      years.set(y.from, y);
    }
  let released = 0n;
  return [...years.values()]
    .sort((a, b) => a.from.localeCompare(b.from))
    .map((y) => {
      const release = subsidyRelease(s, y, fiscalYearStartMonth);
      released += release;
      return { ...y, release, released };
    });
}

/**
 * FC2 receipt: D 5141 (the bank account it is paid into) / C 1311 when received at once, C 34511 when it was granted
 * earlier (FQ17, `grantPosting`), `BQ`.
 */
export const receiptPosting = (label: string, amount: bigint, treasuryId: string, credit: string = SUBSIDIES_RECEIVED): Posting => ({
  journal: "BQ",
  label: `Subvention d’investissement : ${label}`,
  lines: [{ account: BANK, debit: amount, credit: 0n, treasuryId }, { account: credit, debit: 0n, credit: amount }],
});

/** FQ17 (the accountant's opinion of 2026-12-16; PCA p. 100): granted, not yet received, D 34511 / C 1311, `OD`, on its grant day. */
export const grantPosting = (label: string, amount: bigint): Posting => ({
  journal: "OD",
  label: `Subvention d’investissement accordée : ${label}`,
  lines: [{ account: SUBSIDY_RECEIVABLE, debit: amount, credit: 0n }, { account: SUBSIDIES_RECEIVED, debit: 0n, credit: amount }],
});

/**
 * FQ17 (PCA p. 75, "soldés l'un par l'autre"): once the cumulative release reaches the subsidy, D 1311 / C 1319 for its
 * amount, `OD`, once.
 */
export const clearingPosting = (label: string, amount: bigint): Posting => ({
  journal: "OD",
  label: `Subvention d’investissement soldée : ${label}`,
  lines: [{ account: SUBSIDIES_RECEIVED, debit: amount, credit: 0n }, { account: SUBSIDIES_RELEASED, debit: 0n, credit: amount }],
});

/** Released in full by the end of `end` (closes and disposals): the clearing is due (FQ17). */
export const fullyReleased = (s: Subsidy, end: FarmDay, fiscalYearStartMonth: number) => s.receivedOn <= end && releasedTo(s, fiscalYearStartMonth, end) === s.amount;

/**
 * FQ28 (the accountant's opinion of 2026-12-16): the subsidy's asset at `index` (not yet disposed of) is sold or
 * scrapped on `day`. `release`: its share not yet released, D 1319 / C 7577 on that day: what the subsidy has released
 * to the previous fiscal year's end (nothing when it was credited to 1311 in the disposal's year), the assets disposed
 * of on or before `day` counted in full, with this one and without it. `whole`: the subsidy is then released in full,
 * so it is cleared (`clearingPosting`). The close run of the disposal's year leaves `release` out (`yearEndRelease`).
 */
export function disposalRelease(s: Subsidy, index: number, day: FarmDay, fiscalYearStartMonth: number): { release: bigint; whole: boolean } {
  const previousEnd = addFarmDays(fiscalYearOf(day, fiscalYearStartMonth).from, -1);
  const after = { ...s, assets: s.assets.map((a, i) => (i === index ? { ...a, disposedOn: day } : a)) };
  const released = releasedTo(after, fiscalYearStartMonth, previousEnd, day);
  return { release: released - releasedTo(s, fiscalYearStartMonth, previousEnd, day), whole: released === s.amount };
}

/** FQ28: the share of the subsidy its disposals in `year` released on their days. */
const releasedAtDisposals = (s: Subsidy, year: FiscalYear) =>
  s.assets.reduce((sum, a) => sum + (a.disposedOn && a.disposedOn >= year.from && a.disposedOn <= year.to ? (a.releasedAtDisposal ?? 0n) : 0n), 0n);

/**
 * FC2 year-end posting (the close run): the year's release of every subsidy less what its disposals released on their
 * days (FQ28), D 1319 / C 7577, so 1311 stays at the amount received. Negative only when disposals were recorded out of
 * their days' order across a year end (a centime of rounding): then D 7577 / C 1319.
 */
export function yearEndRelease(subsidies: readonly Subsidy[], year: FiscalYear, fiscalYearStartMonth: number): Posting | null {
  const total = subsidies.reduce((sum, s) => sum + subsidyRelease(s, year, fiscalYearStartMonth) - releasedAtDisposals(s, year), 0n);
  if (total === 0n) return null;
  const [debit, credit, amount] = total > 0n ? [SUBSIDIES_RELEASED, SUBSIDY_RELEASE, total] : [SUBSIDY_RELEASE, SUBSIDIES_RELEASED, -total];
  return {
    journal: "OD",
    label: "Quote-part des subventions d’investissement virée au résultat",
    lines: [{ account: debit, debit: amount, credit: 0n }, { account: credit, debit: 0n, credit: amount }],
  };
}

/** FQ28: the share released on a disposal's day, D 1319 / C 7577, `OD`. */
export const disposalPosting = (label: string, amount: bigint): Posting => ({
  journal: "OD",
  label: `Quote-part de subvention virée au résultat (cession) : ${label}`,
  lines: [{ account: SUBSIDIES_RELEASED, debit: amount, credit: 0n }, { account: SUBSIDY_RELEASE, debit: 0n, credit: amount }],
});
