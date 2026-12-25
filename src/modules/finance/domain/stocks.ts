import { divHalfUp } from "@/lib/kernel/money";
import type { Line } from "@/modules/finance/domain/entry";
import { carried, exceptionalCost, splitOf, type ExceptionalDay, type Split, type Weighing } from "@/modules/finance/domain/in-progress";
import type { Posting } from "@/modules/finance/domain/posting";
import type { ItemKind, Unit } from "@/modules/inventory/shared";

// SPEC-finance FC5 (T108): bought stock at the close, counted (else book) quantity × the weighted average cost on the
// fiscal year's last day (S5), and a provision where the owner typed a lower current value (FQ20).

/**
 * §5 "Bought stock by kind": the stock account follows the purchase's family (FN6, `CHARGE_BY_ITEM` in posting.ts) and
 * the variation is the matching 6124 leaf, never 6124 itself (FN4). With the PCA off, 612412 lands on 61241 (FN2), and
 * vaccines and medicines, bought on 6121, stay on 3121 (FQ29). Packaging by its use, on 31231 or 31232 (FQ26).
 */
export const STOCK_ACCOUNTS: Record<ItemKind, { stock: string; variation: string }> = {
  feed: { stock: "3121", variation: "612412" }, // Matières premières / … Agricoles – Animaux
  vaccine: { stock: "3121", variation: "612412" },
  medicine: { stock: "3121", variation: "612412" },
  litter: { stock: "31221", variation: "61242" }, // Matières consommables
  other: { stock: "31221", variation: "61242" },
  gas: { stock: "31223", variation: "61242" }, // Combustibles
  packaging_lost: { stock: "31231", variation: "61243" }, // Emballages perdus / Variation des stocks d’emballage
  packaging_returnable: { stock: "31232", variation: "61243" }, // Emballages récupérables non identifiables
};

export const PROVISION_CHARGE = "61961"; // D.E.P. pour dépréciation des stocks (6196 is subdivided, FN4; CGNC scan p. 297, PCA p. 103)
export const STOCK_PROVISION = "3912"; // Provisions pour dépréciation des matières et fournitures
export const PROVISION_REVERSAL = "7196"; // Reprises sur provisions pour dépréciation de l’actif circulant

/** §7 `stockAtCloseValue`: min(cost, current value), the provision the difference. No current value: at cost (FQ20). */
export function stockAtCloseValue(cost: bigint, current: bigint | null): { value: bigint; provision: bigint } {
  const value = current !== null && current < cost ? current : cost;
  return { value, provision: cost - value };
}

type ItemIn = { id: string; farmId: string; kind: ItemKind; name: string; unit: Unit; lot: string | null; onHand: number };

/** A stock line at the close. `cost` null: not valued (nothing left, or no purchase cost to value it at). */
export type StockAtClose = ItemIn & { quantity: number; cost: bigint | null; current: bigint | null; value: bigint; provision: bigint };

/**
 * Each item on the count day: the quantity counted (FC3), else the book one, × the item's average cost that day (its
 * value ÷ its book quantity), half up to the centime; with the owner's current value, if any.
 */
export function stocksAtClose(items: readonly ItemIn[], values: ReadonlyMap<string, bigint>, counted: ReadonlyMap<string, number>, current: ReadonlyMap<string, bigint>): StockAtClose[] {
  return items.map((i) => {
    const quantity = counted.get(i.id) ?? i.onHand;
    const worth = values.get(i.id) ?? 0n;
    const cost = quantity > 0 && i.onHand > 0 && worth > 0n ? divHalfUp(worth * BigInt(quantity), BigInt(i.onHand)) : null;
    const typed = current.get(i.id) ?? null;
    return { ...i, quantity, cost, current: typed, ...(cost === null ? { value: 0n, provision: 0n } : stockAtCloseValue(cost, typed)) };
  });
}

const sum = (into: Map<string, bigint>, account: string, amount: bigint) => into.set(account, (into.get(account) ?? 0n) + amount);
const sorted = (m: Map<string, bigint>) => [...m].filter(([, a]) => a > 0n).sort(([a], [b]) => a.localeCompare(b));

// SPEC-finance FC5 (T113): eggs in stock, the counted (else book) quantity × the value per egg the owner types (FQ18:
// no computed cost), in the "stock" entry.
export const EGGS_STOCK = "3152"; // Produits finis (d’animaux)
export const EGGS_VARIATION = "71321"; // Variation des stocks de produits finis (7132 is subdivided, FN4; CGNC scan p. 305)

/**
 * A farm's eggs at the close. `perEgg`: the owner's value of one egg, in centimes. `posted`: always, since FQ25's answer
 * (the accountant's opinion of 2026-12-16: 3152 lands on 3151 Produits finis (groupe A) with the PCA off); kept for the
 * close screen until its next change. `missing`: eggs to post without a value, so the run refuses to post.
 */
export type EggsAtClose = { farmId: string; book: number; quantity: number; perEgg: bigint | null; value: bigint; posted: boolean; missing: boolean };

export function eggsAtClose(stock: readonly { farmId: string; eggs: number }[], counted: ReadonlyMap<string, number>, perEgg: ReadonlyMap<string, bigint>): EggsAtClose[] {
  return stock.map(({ farmId, eggs }) => {
    const quantity = counted.get(farmId) ?? eggs;
    const value = perEgg.get(farmId) ?? null;
    return { farmId, book: eggs, quantity, perEgg: value, value: value !== null ? BigInt(quantity) * value : 0n, posted: true, missing: quantity > 0 && value === null };
  });
}

/**
 * FC5: D each stock account / C each 6124 leaf, at cost, in PCA accounts (the close run maps them to the entity's
 * chart, FN2). The eggs: D 3152 / C 71321 (T113; 3151 with the PCA off, FQ25). Null when nothing is valued.
 */
export function yearEndStock(lines: readonly StockAtClose[], eggs: readonly EggsAtClose[] = []): Posting | null {
  const debits = new Map<string, bigint>();
  const credits = new Map<string, bigint>();
  for (const l of lines) {
    if (!l.cost) continue;
    const { stock, variation } = STOCK_ACCOUNTS[l.kind];
    sum(debits, stock, l.cost);
    sum(credits, variation, l.cost);
  }
  for (const e of eggs) {
    sum(debits, EGGS_STOCK, e.value);
    sum(credits, EGGS_VARIATION, e.value);
  }
  const out: Line[] = [...sorted(debits).map(([account, debit]) => ({ account, debit, credit: 0n })), ...sorted(credits).map(([account, credit]) => ({ account, debit: 0n, credit }))];
  return out.length ? { journal: "OD", label: "Stocks de fin d’exercice", lines: out } : null;
}

/**
 * FC4, FC5: one provision entry for the stock lines and the batches in progress whose current value is below cost,
 * D 61961 / C 3912 and C 3913. Null when there is none.
 */
export function yearEndProvision(lines: readonly StockAtClose[], batches: readonly BatchAtClose[] = []): Posting | null {
  const stock = lines.reduce((s, l) => s + l.provision, 0n);
  const inProgress = batches.reduce((s, b) => s + b.provision, 0n);
  if (stock + inProgress === 0n) return null;
  const credits = [[STOCK_PROVISION, stock], [IN_PROGRESS_PROVISION, inProgress]] as const;
  return {
    journal: "OD",
    label: "Provisions pour dépréciation de l’actif circulant",
    lines: [{ account: PROVISION_CHARGE, debit: stock + inProgress, credit: 0n }, ...credits.filter(([, a]) => a > 0n).map(([account, credit]) => ({ account, debit: 0n, credit }))],
  };
}

// SPEC-finance FC4 (T109): meat batches still open on the fiscal year's last day, at their production cost engaged to
// that day (FQ19: direct costs, depreciation and indirect production costs, PCA pp. 42–43), against a current value
// from the last weighing and the last sale price (FQ20). T129 (the accountant's opinion of 2026-12-16): net of the VAT a
// registered entity recovers, without the cost an exceptional mortality carried, split by weight when part was sold.

export const IN_PROGRESS = "31322"; // Animaux (3132 Encours de Production); 31311 with the PCA off (FQ25)
export const IN_PROGRESS_VARIATION = "71311"; // Variation des stocks de biens produits en cours (7131 is subdivided, FN4; CGNC scan p. 305)
export const IN_PROGRESS_PROVISION = "3913"; // Provisions pour dépréciation des produits en cours

/** FC4's scope: the types sold as meat. Pullets and layers are FC6, not valued until FQ7 (T114, T115). */
export const MEAT_TYPES: readonly string[] = ["broiler", "turkey", "beldi", "duck", "quail"];

/**
 * §7 `batchInProgressValue`, by head (the pullets on 23962, FC6): cost engaged × on hand ÷ (on hand + sold), half up
 * (the dead are carried by the survivors); the provision is cost − current value when positive. No current value: at
 * cost. A meat batch splits by weight when it can (`carried`, T129).
 */
export function batchInProgressValue(engaged: bigint, onHand: number, sold: number, current: bigint | null): { cost: bigint; provision: bigint } {
  const cost = carried(engaged, onHand, onHand, { birds: sold, grams: null }, null);
  return { cost, provision: stockAtCloseValue(cost, current).provision };
}

type Sale = { kind: "live" | "perHead"; pricePerKgCentimes: bigint; amountCentimes: bigint; birds: number };

/**
 * FQ20's default current value: birds on hand × the last average weighing × the last price per kg, or × the last
 * price per head for a sale by the head; half up once. Null without a sale, or a sale by the kg without a weighing.
 */
export function suggestedValue(onHand: number, weighing: Weighing | null, sale: Sale | null): bigint | null {
  if (!sale) return null;
  if (sale.kind === "perHead") return sale.birds > 0 ? divHalfUp(BigInt(onHand) * sale.amountCentimes, BigInt(sale.birds)) : null;
  if (!weighing || weighing.count <= 0) return null;
  return divHalfUp(BigInt(onHand) * BigInt(weighing.totalGrams) * sale.pricePerKgCentimes, BigInt(weighing.count) * 1000n);
}

/**
 * FQ19: the production cost engaged, shown in the close preview. `direct`: chicks, valued consumptions, M1 other costs
 * and the production expenses charged to the batch; `depreciation`: its share of the production assets' charge
 * (`depreciationShares`); `indirect`: its share of the shared production expenses and pay months (FN14).
 */
export type EngagedCosts = { direct: bigint; depreciation: bigint; indirect: bigint };
/**
 * `soldGrams`: the farm weight of the birds sold, null when a sale has none; `exceptional`: its days of exceptional
 * mortality up to the last day (T129). Both absent: no weight, no exceptional mortality.
 */
type BatchIn = { id: string; farmId: string; houseName: string; species: string; onHand: number; sold: number; costs: EngagedCosts; soldGrams?: number | null; exceptional?: readonly ExceptionalDay[] };

/**
 * A batch open on the last day. `engaged`: the sum of its `costs`. `valued` false: a pullet or layer batch, listed "non
 * valorisés (FQ7)". `excluded` and `exceptionalDead` (T129): the cost the birds of an exceptional mortality carried up
 * to their death, left in the year's charges, and those birds; `split`: how the rest is split (`splitOf`). `current`:
 * the owner's value, else the suggested one; `missing`: valued at a cost with neither, so the run refuses to post.
 */
export type BatchAtClose = BatchIn & {
  engaged: bigint;
  valued: boolean;
  excluded: bigint;
  exceptionalDead: number;
  split: Split;
  cost: bigint;
  suggested: bigint | null;
  typed: bigint | null;
  current: bigint | null;
  provision: bigint;
  missing: boolean;
};

export function batchesAtClose(batches: readonly BatchIn[], weighings: ReadonlyMap<string, Weighing>, sales: ReadonlyMap<string, Sale>, typed: ReadonlyMap<string, bigint>): BatchAtClose[] {
  return batches.map((b) => {
    const valued = MEAT_TYPES.includes(b.species);
    const suggested = valued ? suggestedValue(b.onHand, weighings.get(b.id) ?? null, sales.get(`${b.farmId}:${b.species}`) ?? null) : null;
    const own = valued ? (typed.get(b.id) ?? null) : null;
    const current = own ?? suggested;
    const engaged = b.costs.direct + b.costs.depreciation + b.costs.indirect;
    // T129: the exceptional mortality's cost out, then the rest between the present and the sold, by weight when it can
    const excluded = valued ? exceptionalCost(b.exceptional ?? []) : 0n;
    const sold = { birds: b.sold, grams: b.soldGrams ?? null };
    const weighing = weighings.get(b.id) ?? null;
    const cost = valued ? carried(engaged - excluded, b.onHand, b.onHand, sold, weighing) : 0n;
    const provision = valued ? stockAtCloseValue(cost, current).provision : 0n;
    const exceptionalDead = (b.exceptional ?? []).reduce((s, d) => s + d.dead, 0);
    return { ...b, engaged, valued, excluded, exceptionalDead, split: splitOf(sold, weighing), cost, suggested, typed: own, current, provision, missing: cost > 0n && current === null };
  });
}

/** FC4: D 31322 / C 71311 at cost for the batches valued. Null when nothing is. */
export function yearEndBatches(batches: readonly BatchAtClose[]): Posting | null {
  const total = batches.reduce((s, b) => s + b.cost, 0n);
  if (total === 0n) return null;
  return { journal: "OD", label: "Encours de production : animaux", lines: [{ account: IN_PROGRESS, debit: total, credit: 0n }, { account: IN_PROGRESS_VARIATION, debit: 0n, credit: total }] };
}
