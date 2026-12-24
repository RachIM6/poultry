import { describe, expect, it } from "vitest";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { ASSET_CATEGORIES, type AssetCategory, type DepreciableAsset } from "@/modules/finance/domain/assets";
import { fiscalYearOf } from "@/modules/finance/domain/entry";
import {
  checkSubsidy,
  clearingPosting,
  disposalPosting,
  disposalRelease,
  fullyReleased,
  grantPosting,
  receiptPosting,
  releaseSchedule,
  subsidyRelease,
  yearEndRelease,
  type Subsidy,
} from "@/modules/finance/domain/subsidies";

const day = (d: string) => d as FarmDay;
const year = (y: number) => ({ from: day(`${y}-01-01`), to: day(`${y}-12-31`) });
// SPEC-finance §7.1 A: the generator, 47 350,00, in service on 18 Sep 2026, 84 months; a subsidy of 14 205,00 on it.
const generator: DepreciableAsset & { category: AssetCategory } = { category: "equipment", cost: 4_735_000n, residual: 0n, lifeMonths: 84, inServiceOn: day("2026-09-18"), disposedOn: null, opening: null };
const subsidy: Subsidy = { amount: 1_420_500n, receivedOn: day("2026-10-05"), inalienableYears: null, assets: [generator] };
// SPEC-finance §7.1 E (FQ17): land bought 30 000,00, never depreciated.
const land: DepreciableAsset & { category: AssetCategory } = { category: "land", cost: 3_000_000n, residual: 0n, lifeMonths: null, inServiceOn: day("2026-09-01"), disposedOn: null, opening: null };
const sum = (xs: bigint[]) => xs.reduce((s, x) => s + x, 0n);

describe("subsidyRelease (SPEC-finance FC2, FQ17, §7)", () => {
  it("§7.1 A: 676,43 in 2026, 2 029,29 in 2027, rounded once per cumulative figure", () => {
    expect(subsidyRelease(subsidy, year(2026), 1)).toBe(67_643n); // 1 420 500 × 225 476 ÷ 4 735 000 = 67 642,8
    expect(subsidyRelease(subsidy, year(2027), 1)).toBe(202_929n); // 270 571,5 → 270 572 released to date, − 67 643
    const schedule = releaseSchedule(subsidy, 1);
    expect(schedule.map((y) => [y.from.slice(0, 4), y.release])).toEqual([
      ["2026", 67_643n], ["2027", 202_929n], ["2028", 202_928n], ["2029", 202_929n], ["2030", 202_928n], ["2031", 202_929n], ["2032", 202_928n], ["2033", 135_286n],
    ]);
    expect(schedule.at(-1)?.released).toBe(1_420_500n);
  });

  it("releases nothing before the year received; that year catches up with the depreciation so far", () => {
    const late = { ...subsidy, receivedOn: day("2027-03-01") };
    expect(subsidyRelease(late, year(2026), 1)).toBe(0n);
    expect(subsidyRelease(late, year(2027), 1)).toBe(270_572n); // 2026's share too
    expect(subsidyRelease(late, year(2028), 1)).toBe(202_928n);
  });

  it("FQ28: releases the rest on the disposal day, then clears; the close run of that year releases nothing more", () => {
    // Released to 31 Dec 2027: 270 572; the rest 1 420 500 − 270 572 = 1 149 928 on 15 Mar 2028, the whole subsidy.
    expect(disposalRelease(subsidy, 0, day("2028-03-15"), 1)).toEqual({ release: 1_149_928n, whole: true });
    const sold: Subsidy = { ...subsidy, assets: [{ ...generator, disposedOn: day("2028-03-15"), releasedAtDisposal: 1_149_928n }] };
    expect(releaseSchedule(sold, 1).map((y) => y.release)).toEqual([67_643n, 202_929n, 1_149_928n]); // the year's, closes and disposals
    expect(yearEndRelease([sold], year(2028), 1)).toBeNull(); // the disposal posted it
    expect(subsidyRelease(sold, year(2029), 1)).toBe(0n);
    expect([fullyReleased(sold, day("2027-12-31"), 1), fullyReleased(sold, day("2028-12-31"), 1)]).toEqual([false, true]);
    // Disposed of before the change (nothing kept): the close run of the disposal's year releases the rest.
    expect(yearEndRelease([{ ...sold, assets: [{ ...generator, disposedOn: day("2028-03-15") }] }], year(2028), 1)?.lines[0].debit).toBe(1_149_928n);
  });

  it("posts the receipt D 5141 / C 1311 (BQ) and the year's release D 1319 / C 7577 (OD)", () => {
    expect(receiptPosting("Fonds de développement agricole", 1_420_500n, "bank-1")).toEqual({
      journal: "BQ",
      label: "Subvention d’investissement : Fonds de développement agricole",
      lines: [{ account: "5141", debit: 1_420_500n, credit: 0n, treasuryId: "bank-1" }, { account: "1311", debit: 0n, credit: 1_420_500n }],
    });
    const twice = yearEndRelease([subsidy, { ...subsidy, amount: 100n }], year(2026), 1);
    expect(twice?.journal).toBe("OD");
    expect(twice?.lines).toEqual([{ account: "1319", debit: 67_648n, credit: 0n }, { account: "7577", debit: 0n, credit: 67_648n }]); // 67 643 + 4,76 → 5
    expect(yearEndRelease([subsidy], year(2025), 1)).toBeNull();
  });

  it("accepts land (FQ17, PCA p. 75); refuses no asset, or depreciable assets with nothing to depreciate", () => {
    expect(checkSubsidy([])).toEqual({ ok: false, error: "SUBSIDY_NO_ASSET" });
    expect(checkSubsidy([land]).ok).toBe(true);
    expect(checkSubsidy([land, generator]).ok).toBe(true);
    expect(checkSubsidy([{ ...land, cost: 0n }])).toEqual({ ok: false, error: "SUBSIDY_NO_ASSET" });
    expect(checkSubsidy([{ ...generator, residual: generator.cost }])).toEqual({ ok: false, error: "SUBSIDY_NO_ASSET" });
    expect(checkSubsidy([land, { ...generator, residual: generator.cost }])).toEqual({ ok: false, error: "SUBSIDY_NO_ASSET" });
    expect(checkSubsidy([generator]).ok).toBe(true);
  });

  it("§7.1 E: land without an inalienability clause releases a tenth a year from the year received", () => {
    const onLand: Subsidy = { amount: 5_000_000n, receivedOn: day("2026-10-05"), inalienableYears: null, assets: [land] };
    const schedule = releaseSchedule(onLand, 1);
    expect(schedule.map((y) => [y.from.slice(0, 4), y.release])).toEqual(Array.from({ length: 10 }, (_, k) => [String(2026 + k), 500_000n]));
    expect(subsidyRelease(onLand, year(2036), 1)).toBe(0n);
    expect(yearEndRelease([onLand], year(2026), 1)?.lines).toEqual([{ account: "1319", debit: 500_000n, credit: 0n }, { account: "7577", debit: 0n, credit: 500_000n }]);
  });

  it("§7.1 E: over the inalienable years when the contract has the clause, the last year taking what is left", () => {
    const three: Subsidy = { amount: 5_000_000n, receivedOn: day("2026-10-05"), inalienableYears: 3, assets: [land] };
    expect(releaseSchedule(three, 1).map((y) => y.release)).toEqual([1_666_667n, 1_666_667n, 1_666_666n]);
    const tiny: Subsidy = { ...three, amount: 5n, inalienableYears: 10 }; // 0,5 centime a year rounds up: capped, never negative
    expect(releaseSchedule(tiny, 1).map((y) => y.release)).toEqual([1n, 1n, 1n, 1n, 1n, 0n, 0n, 0n, 0n, 0n]);
    const late: Subsidy = { ...three, receivedOn: day("2028-02-01") }; // received later: its first year is 2028
    expect([2027, 2028, 2031].map((y) => subsidyRelease(late, year(y), 1))).toEqual([0n, 1_666_667n, 0n]);
  });

  it("§7.1 E: land and the generator share the subsidy by cost, each part by its own rule", () => {
    const mixed: Subsidy = { amount: 2_000_000n, receivedOn: day("2026-10-05"), inalienableYears: null, assets: [land, generator] };
    // land 2 000 000 × 3 000 000 ÷ 7 735 000 = 775 694,9 → 775 695, a tenth 77 570; the generator's 1 224 305 × 225 476 ÷ 4 735 000 → 58 300
    expect(subsidyRelease(mixed, year(2026), 1)).toBe(135_870n);
    expect(subsidyRelease(mixed, year(2027), 1)).toBe(252_471n); // 77 570 + 233 201 − 58 300
    const schedule = releaseSchedule(mixed, 1);
    expect(schedule.map((y) => y.from.slice(0, 4))).toEqual(["2026", "2027", "2028", "2029", "2030", "2031", "2032", "2033", "2034", "2035"]);
    expect(schedule.at(-1)?.released).toBe(2_000_000n);
  });

  it("FQ28: a land disposed of releases the rest of its part on the disposal day", () => {
    const onLand: Subsidy = { amount: 5_000_000n, receivedOn: day("2026-10-05"), inalienableYears: null, assets: [land] };
    expect(disposalRelease(onLand, 0, day("2029-06-30"), 1)).toEqual({ release: 3_500_000n, whole: true }); // 3 tenths released to 2028
    const sold: Subsidy = { ...onLand, assets: [{ ...land, disposedOn: day("2029-06-30"), releasedAtDisposal: 3_500_000n }] };
    expect(releaseSchedule(sold, 1).map((y) => y.release)).toEqual([500_000n, 500_000n, 500_000n, 3_500_000n, 0n, 0n, 0n, 0n, 0n, 0n]);
    expect(yearEndRelease([sold], year(2029), 1)).toBeNull();
  });

  it("§7.1 J (FQ28): one of two financed assets disposed of releases only its share; the land goes on, then clears", () => {
    const mixed: Subsidy = { amount: 2_000_000n, receivedOn: day("2026-10-05"), inalienableYears: null, assets: [land, generator] };
    // Released to 31 Dec 2027: the land's 2 × 77 570 + the generator's 1 224 305 × 901 905 ÷ 4 735 000 = 233 201,01 → 233 201,
    // 388 341. On 15 Mar 2028 the generator counts in full: 155 140 + 1 224 305 = 1 379 445, so 991 104 on the day.
    expect(disposalRelease(mixed, 1, day("2028-03-15"), 1)).toEqual({ release: 991_104n, whole: false });
    const sold: Subsidy = { ...mixed, assets: [land, { ...generator, disposedOn: day("2028-03-15"), releasedAtDisposal: 991_104n }] };
    expect([2026, 2027, 2028, 2029].map((y) => yearEndRelease([sold], year(y), 1)?.lines[0].debit)).toEqual([135_870n, 252_471n, 77_570n, 77_570n]); // the land's tenth only from 2028
    expect(releaseSchedule(sold, 1).map((y) => y.release)).toEqual([135_870n, 252_471n, 1_068_674n, 77_570n, 77_570n, 77_570n, 77_570n, 77_570n, 77_570n, 77_565n]);
    // The land sold on 30 Jun 2029: its part 775 695 less 3 tenths 232 710, and the subsidy is released in full.
    expect(disposalRelease(sold, 0, day("2029-06-30"), 1)).toEqual({ release: 542_985n, whole: true });
    // Granted in the disposal's year: the disposed asset's share in full on the day, the others' catch-up at the close.
    const g2 = { ...generator, cost: 2_000_000n };
    const late: Subsidy = { amount: 1_000_000n, receivedOn: day("2028-02-01"), inalienableYears: null, assets: [generator, g2] };
    expect(disposalRelease(late, 1, day("2028-05-10"), 1)).toEqual({ release: 296_956n, whole: false }); // 1 000 000 × 2 000 000 ÷ 6 735 000
    const lateSold: Subsidy = { ...late, assets: [generator, { ...g2, disposedOn: day("2028-05-10"), releasedAtDisposal: 296_956n }] };
    expect(yearEndRelease([lateSold], year(2028), 1)?.lines[0].debit).toBe(234_348n); // (1 578 333 + 2 000 000) × 1 000 000 ÷ 6 735 000 → 531 304 − 296 956
  });

  it("FQ17 (the accountant's opinion of 2026-12-16): the grant on 34511, its receipt, the clearing and the disposal's release", () => {
    expect(grantPosting("Aide", 1_420_500n)).toEqual({
      journal: "OD",
      label: "Subvention d’investissement accordée : Aide",
      lines: [{ account: "34511", debit: 1_420_500n, credit: 0n }, { account: "1311", debit: 0n, credit: 1_420_500n }],
    });
    expect(receiptPosting("Aide", 1_420_500n, "bank-1", "34511").lines).toEqual([{ account: "5141", debit: 1_420_500n, credit: 0n, treasuryId: "bank-1" }, { account: "34511", debit: 0n, credit: 1_420_500n }]);
    expect(clearingPosting("Aide", 1_420_500n)).toEqual({
      journal: "OD",
      label: "Subvention d’investissement soldée : Aide",
      lines: [{ account: "1311", debit: 1_420_500n, credit: 0n }, { account: "1319", debit: 0n, credit: 1_420_500n }],
    });
    expect(disposalPosting("Aide", 991_104n).lines).toEqual([{ account: "1319", debit: 991_104n, credit: 0n }, { account: "7577", debit: 0n, credit: 991_104n }]);
    expect([fullyReleased(subsidy, day("2032-12-31"), 1), fullyReleased(subsidy, day("2033-12-31"), 1), fullyReleased({ ...subsidy, receivedOn: day("2034-01-10") }, day("2033-12-31"), 1)]).toEqual([false, true, false]);
    // A disposal recorded out of its day's order across a year end may leave the close a centime over: taken back.
    const over: Subsidy = { ...subsidy, assets: [{ ...generator, disposedOn: day("2028-03-15"), releasedAtDisposal: 1_149_929n }] };
    expect(yearEndRelease([over], year(2028), 1)?.lines).toEqual([{ account: "7577", debit: 1n, credit: 0n }, { account: "1319", debit: 0n, credit: 1n }]);
  });

  // Property (seeded, the same run every time, no fast-check): for any subsidy on 1–3 assets (cost, residual, life,
  // in-service day, opening balance or not, land or not with any inalienable years, any fiscal-year start, received any
  // day), the releases by year never go negative and add up to the subsidy over the assets' life and the land's years;
  // the close run's entry is the year's release.
  it("adds the releases up to the subsidy for any assets, receipt day and fiscal year", () => {
    let seed = 17;
    const next = (n: number) => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648), seed % n);
    const anyDay = (from: number, years: number) => day(`${from + next(years)}-${String(1 + next(12)).padStart(2, "0")}-${String(1 + next(28)).padStart(2, "0")}`);
    const depreciable = ASSET_CATEGORIES.filter((c) => !c.includes("land"));
    const lands = ASSET_CATEGORIES.filter((c) => c.includes("land") && !c.includes("other")); // land, prepared land
    for (let run = 0; run < 1000; run++) {
      const startMonth = 1 + next(12);
      const assets = Array.from({ length: 1 + next(3) }, () => {
        const cost = BigInt(1 + next(500_000_000));
        const residual = next(3) === 0 ? BigInt(next(Number(cost))) : 0n;
        const lifeMonths = 1 + next(240);
        const inServiceOn = anyDay(2015, 15);
        const months = next(lifeMonths); // an asset bought before Dawra: some of its life already used
        const at = Number(inServiceOn.slice(0, 4)) * 12 + Number(inServiceOn.slice(5, 7)) - 1 + months; // that many months later
        const on = day(`${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}-01`);
        const opening = next(4) === 0 ? { on, accumulated: ((cost - residual) * BigInt(months)) / BigInt(lifeMonths) } : null;
        if (next(4) === 0) return { category: lands[next(lands.length)], cost, residual: 0n, lifeMonths: null, inServiceOn, disposedOn: null, opening: null }; // FQ17
        return { category: depreciable[next(depreciable.length)], cost, residual, lifeMonths, inServiceOn, disposedOn: null, opening };
      });
      const s: Subsidy = { amount: BigInt(1 + next(200_000_000)), receivedOn: anyDay(2014, 40), inalienableYears: next(2) === 0 ? null : 1 + next(30), assets };
      if (!checkSubsidy(assets).ok) continue; // every residual at cost
      const schedule = releaseSchedule(s, startMonth);
      expect(schedule[0].from, `run ${run}`).toBe(fiscalYearOf(s.receivedOn, startMonth).from);
      expect(schedule.every((y) => y.release >= 0n), `run ${run}`).toBe(true);
      expect(sum(schedule.map((y) => y.release)), `run ${run}`).toBe(s.amount);
      for (const y of schedule) expect(yearEndRelease([s], y, startMonth)?.lines[0].debit ?? 0n, `run ${run}`).toBe(y.release);
    }
  });

  // Property (FQ28, T122), the same generator with another seed: some assets disposed of, in their days' order, each
  // releasing its rest on its day (none when the subsidy is credited to 1311 later: the close takes it); the close runs
  // never go negative, the disposals and the closes add up to the subsidy, and it is then released in full.
  it("adds the disposals' and the closes' releases up to the subsidy, whatever is disposed of and when", () => {
    let seed = 29;
    const next = (n: number) => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648), seed % n);
    const anyDay = (from: number, years: number) => day(`${from + next(years)}-${String(1 + next(12)).padStart(2, "0")}-${String(1 + next(28)).padStart(2, "0")}`);
    const depreciable = ASSET_CATEGORIES.filter((c) => !c.includes("land"));
    const lands = ASSET_CATEGORIES.filter((c) => c.includes("land") && !c.includes("other")); // land, prepared land
    for (let run = 0; run < 1000; run++) {
      const startMonth = 1 + next(12);
      const assets = Array.from({ length: 1 + next(3) }, () => {
        const cost = BigInt(1 + next(500_000_000));
        const residual = next(3) === 0 ? BigInt(next(Number(cost))) : 0n;
        const lifeMonths = 1 + next(240);
        const inServiceOn = anyDay(2015, 15);
        const months = next(lifeMonths); // an asset bought before Dawra: some of its life already used
        const at = Number(inServiceOn.slice(0, 4)) * 12 + Number(inServiceOn.slice(5, 7)) - 1 + months; // that many months later
        const on = day(`${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}-01`);
        const opening = next(4) === 0 ? { on, accumulated: ((cost - residual) * BigInt(months)) / BigInt(lifeMonths) } : null;
        if (next(4) === 0) return { category: lands[next(lands.length)], cost, residual: 0n, lifeMonths: null, inServiceOn, disposedOn: null, opening: null }; // FQ17
        return { category: depreciable[next(depreciable.length)], cost, residual, lifeMonths, inServiceOn, disposedOn: null, opening };
      });
      const s: Subsidy = { amount: BigInt(1 + next(200_000_000)), receivedOn: anyDay(2014, 40), inalienableYears: next(2) === 0 ? null : 1 + next(30), assets };
      if (!checkSubsidy(assets).ok) continue; // every residual at cost
      const last = releaseSchedule(s, startMonth).at(-1)!;
      expect(fullyReleased(s, last.to, startMonth), `run ${run}`).toBe(true);
      let state: Subsidy = s;
      let onDisposals = 0n;
      // next(7), not next(2): the generator's low bits repeat, so next(2) would pick the land alone.
      const disposals = assets.flatMap((a, i) => (next(7) < 3 ? [{ i, on: day(`${Number(a.inServiceOn.slice(0, 4)) + next(25)}-${String(1 + next(12)).padStart(2, "0")}-${String(1 + next(28)).padStart(2, "0")}`) }] : []));
      for (const { i, on } of disposals.filter((d) => d.on >= (assets[d.i].opening?.on ?? assets[d.i].inServiceOn)).sort((a, b) => a.on.localeCompare(b.on))) {
        const { release } = on >= s.receivedOn ? disposalRelease(state, i, on, startMonth) : { release: undefined }; // granted later: the close takes it
        expect(release ?? 0n, `run ${run}`).toBeGreaterThanOrEqual(0n);
        onDisposals += release ?? 0n;
        state = { ...state, assets: state.assets.map((a, k) => (k === i ? { ...a, disposedOn: on, releasedAtDisposal: release } : a)) };
      }
      const closes = releaseSchedule(state, startMonth).map((y) => {
        const p = yearEndRelease([state], y, startMonth);
        return p === null ? 0n : p.lines[0].account === "1319" ? p.lines[0].debit : -p.lines[0].debit;
      });
      expect(closes.every((c) => c >= 0n), `run ${run}`).toBe(true);
      expect(sum(closes) + onDisposals, `run ${run}`).toBe(s.amount);
    }
  });
});
