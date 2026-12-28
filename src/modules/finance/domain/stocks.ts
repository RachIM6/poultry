import { divHalfUp } from "@/lib/kernel/money";
import { fail, ok, type Result } from "@/lib/kernel/result";
import type { Line } from "@/modules/finance/domain/entry";
import { carried, exceptionalCost, splitOf, type ExceptionalDay, type Split, type Weighing } from "@/modules/finance/domain/in-progress";
import type { Posting } from "@/modules/finance/domain/posting";
import type { ItemKind, Unit } from "@/modules/inventory/shared";

// SPEC-finance FC5 (T108): bought stock at the close, counted (else book) quantity × the weighted average cost on the
// fiscal year's last day (S5), and a provision where the owner typed a lower current value (FQ20), with its reason (T131).

/**
 * §5 "Bought stock by kind": the stock account follows the purchase's family (FN6, `CHARGE_BY_ITEM` in posting.ts) and
 * the variation is the matching 6124 leaf, never 6124 itself (FN4). With the PCA off, 612412 lands on 61241 (FN2), and
 * vaccines and medicines, bought on 6121, stay on 3121 (FQ29). Packaging by its use, on 31231 or 31232 (FQ26).
 */
export const STOCK_ACCOUNTS: Record<ItemKind, { stock: string; variation: string }> = {
  feed: { stock: "3121", variation: "612412" }, // Matières premières / … Agricoles – Animaux
  vaccine: { stock: "3121", variation: "612412" },
  medicine: { stock: "3121", variation: "612412" },
  disinfectant: { stock: "3121", variation: "612412" }, // bought on 612123 (T143), so 6121's family, as vaccines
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

/**
 * A stock line at the close. `cost` null: not valued (nothing left, or no purchase cost to value it at). T131:
 * `reason` the owner's for a provision; `toConfirm`: a provision without one (a value typed before T131), which the
 * run refuses to post.
 */
export type StockAtClose = ItemIn & { quantity: number; cost: bigint | null; current: bigint | null; reason: string | null; value: bigint; provision: bigint; toConfirm: boolean };

/**
 * Each item on the count day: the quantity counted (FC3), else the book one, × the item's average cost that day (its
 * value ÷ its book quantity), half up to the centime; with the owner's current value and its reason, if any.
 */
export function stocksAtClose(items: readonly ItemIn[], values: ReadonlyMap<string, bigint>, counted: ReadonlyMap<string, number>, current: ReadonlyMap<string, bigint>, reasons: ReadonlyMap<string, string> = new Map()): StockAtClose[] {
  return items.map((i) => {
    const quantity = counted.get(i.id) ?? i.onHand;
    const worth = values.get(i.id) ?? 0n;
    const cost = quantity > 0 && i.onHand > 0 && worth > 0n ? divHalfUp(worth * BigInt(quantity), BigInt(i.onHand)) : null;
    const typed = current.get(i.id) ?? null;
    const reason = reasons.get(i.id) ?? null;
    const at = cost === null ? { value: 0n, provision: 0n } : stockAtCloseValue(cost, typed);
    return { ...i, quantity, cost, current: typed, reason, ...at, toConfirm: at.provision > 0n && !reason };
  });
}

/**
 * T131 (the accountant's opinion of 2026-12-16, CGI art. 10-I-F-2°): a current value below a bought stock's cost needs
 * the reason for its provision, what loses value and why. The reason kept: the one typed for a provision, none without.
 */
export function stockValueReason(cost: bigint, current: bigint | null, reason: string | null): Result<string | null, "PROVISION_REASON_REQUIRED"> {
  if (stockAtCloseValue(cost, current).provision === 0n) return ok(null);
  return reason ? ok(reason) : fail("PROVISION_REASON_REQUIRED");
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

type Sale = { kind: "live" | "perHead"; pricePerKgCentimes: bigint; amountCentimes: bigint; birds: number; day?: string };

// SPEC-finance FC4, FQ20 (T130; the accountant's opinion of 2026-12-16, PCA p. 51): the current value of a meat batch at
// the close follows the PCA's order of price sources, is net of the point-of-sale costs and carries its justification.

/** PCA p. 51's order: a published (active) market's price first; else the last sale price, the context unchanged; else similar assets or a sector reference. */
export const PRICE_SOURCES = ["market", "lastSale", "similar"] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];
export type DatedWeighing = Weighing & { day: string };

/**
 * The owner's confirmed basis of a batch's current value (T130), one `YearEndValue` row: the price's source, the
 * price per kg (per head when `weighing` is null), the batch's point-of-sale costs, the reason for a provision, the
 * weighing it was confirmed on and the price's proof (a stored file), if any.
 */
export type ValueBasis = { id: string; source: PriceSource; price: bigint; costs: bigint; reason: string | null; weighing: DatedWeighing | null; proofFileId: string | null };

/**
 * §7 `currentValue`: birds on hand × the weighing's average × the price per kg, or × the price per head without a
 * weighing, half up once, less the point-of-sale costs (no transport), never below 0.
 */
export function currentValue(onHand: number, weighing: Weighing | null, price: bigint, costs: bigint): bigint {
  const gross = weighing ? divHalfUp(BigInt(onHand) * BigInt(weighing.totalGrams) * price, BigInt(weighing.count) * 1000n) : BigInt(onHand) * price;
  return gross > costs ? gross - costs : 0n;
}

/** The unit of a batch's price: per kg when it was weighed and its type's last sale was not by the head; else per head. */
export const priceUnit = (weighing: Weighing | null, sale: Sale | null): "kg" | "head" => (weighing && weighing.count > 0 && sale?.kind !== "perHead" ? "kg" : "head");

/** The last sale's price in that unit: per kg for a sale by the kg, per head (amount ÷ birds, half up) for one by the head; else null. */
export function lastSalePrice(unit: "kg" | "head", sale: Sale | null): bigint | null {
  if (unit === "kg") return sale?.kind === "live" ? sale.pricePerKgCentimes : null;
  return sale?.kind === "perHead" && sale.birds > 0 ? divHalfUp(sale.amountCentimes, BigInt(sale.birds)) : null;
}

/**
 * FQ20's suggestion, source "last sale price": birds on hand × the last average weighing × the last price per kg, or
 * × the last price per head for a sale by the head (`currentValue`, no point-of-sale cost). Null without a sale, or a
 * sale by the kg without a weighing.
 */
export function suggestedValue(onHand: number, weighing: Weighing | null, sale: Sale | null): bigint | null {
  const unit = priceUnit(weighing, sale);
  const price = lastSalePrice(unit, sale);
  return price === null ? null : currentValue(onHand, unit === "kg" ? weighing : null, price, 0n);
}

const sameWeighing = (a: DatedWeighing | null, b: DatedWeighing | null) => a === b || (a !== null && b !== null && a.day === b.day && a.count === b.count && a.totalGrams === b.totalGrams);

/**
 * A basis holds while the facts it was confirmed on do: the same weighing (none for a price per head) and, for the
 * last sale price, the same price. Otherwise the line is back to the suggestion, to confirm again.
 */
const holds = (basis: ValueBasis, weighing: DatedWeighing | null, salePrice: bigint | null) => sameWeighing(basis.weighing, weighing) && (basis.source !== "lastSale" || basis.price === salePrice);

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
 * to their death, left in the year's charges, and those birds; `split`: how the rest is split (`splitOf`). T130:
 * `unit` of the price, `weighing` the last one (used for the value by the kg), `lastSale` its price in that unit and
 * its day; `basis` the owner's, `confirmed` while it holds; `current`: from the confirmed basis, else the suggested
 * one; `missing`: valued at a cost with neither, `toConfirm`: a provision without a confirmed source and its reason.
 * The run refuses to post either.
 */
export type BatchAtClose = BatchIn & {
  engaged: bigint;
  valued: boolean;
  excluded: bigint;
  exceptionalDead: number;
  split: Split;
  cost: bigint;
  unit: "kg" | "head";
  weighing: DatedWeighing | null;
  lastSale: { price: bigint; day: string | null } | null;
  suggested: bigint | null;
  basis: ValueBasis | null;
  confirmed: boolean;
  current: bigint | null;
  provision: bigint;
  missing: boolean;
  toConfirm: boolean;
};

export function batchesAtClose(batches: readonly BatchIn[], weighings: ReadonlyMap<string, DatedWeighing>, sales: ReadonlyMap<string, Sale>, bases: ReadonlyMap<string, ValueBasis>): BatchAtClose[] {
  return batches.map((b) => {
    const valued = MEAT_TYPES.includes(b.species);
    const weighing = weighings.get(b.id) ?? null;
    const sale = sales.get(`${b.farmId}:${b.species}`) ?? null;
    const unit = priceUnit(weighing, sale);
    const used = unit === "kg" ? weighing : null; // the weighing the value is computed on
    const salePrice = valued ? lastSalePrice(unit, sale) : null;
    const suggested = salePrice === null ? null : currentValue(b.onHand, used, salePrice, 0n);
    const basis = valued ? (bases.get(b.id) ?? null) : null;
    const confirmed = basis !== null && holds(basis, used, salePrice);
    const current = confirmed ? currentValue(b.onHand, used, basis.price, basis.costs) : suggested;
    const engaged = b.costs.direct + b.costs.depreciation + b.costs.indirect;
    // T129: the exceptional mortality's cost out, then the rest between the present and the sold, by weight when it can
    const excluded = valued ? exceptionalCost(b.exceptional ?? []) : 0n;
    const sold = { birds: b.sold, grams: b.soldGrams ?? null };
    const cost = valued ? carried(engaged - excluded, b.onHand, b.onHand, sold, weighing) : 0n;
    const provision = valued ? stockAtCloseValue(cost, current).provision : 0n;
    const exceptionalDead = (b.exceptional ?? []).reduce((s, d) => s + d.dead, 0);
    const lastSale = salePrice === null ? null : { price: salePrice, day: sale?.day ?? null };
    // T130: a provision posts only from a source the owner confirmed, with the reason (CGI art. 10-I-F-2°)
    const toConfirm = provision > 0n && !(confirmed && basis.reason);
    return { ...b, engaged, valued, excluded, exceptionalDead, split: splitOf(sold, weighing), cost, unit, weighing, lastSale, suggested, basis, confirmed, current, provision, missing: cost > 0n && current === null, toConfirm };
  });
}

/** What the owner types for a batch line (T130): no source puts it back on the suggestion. */
export type TypedBasis = { source: PriceSource | null; price: bigint | null; costs: bigint; reason: string | null };
export type ConfirmedBasis = Omit<ValueBasis, "id" | "proofFileId">;

/**
 * T130: the basis the owner confirms for a meat batch at the close, on the line's facts. The last sale price is the
 * sale's (its field left empty or equal), the others are typed, above 0; the weighing is the one the value uses (none
 * by the head); a provision resulting needs its reason. Null: no source.
 */
export function confirmBasis(line: BatchAtClose, typed: TypedBasis): Result<ConfirmedBasis | null, "INVALID_INPUT" | "LAST_SALE_PRICE_DIFFERS" | "PROVISION_REASON_REQUIRED"> {
  if (typed.source === null) return ok(null);
  const sale = line.lastSale?.price ?? null;
  if (typed.source === "lastSale" && typed.price !== null && typed.price !== sale) return fail(sale === null ? "INVALID_INPUT" : "LAST_SALE_PRICE_DIFFERS");
  const price = typed.source === "lastSale" ? sale : typed.price;
  if (price === null || price <= 0n || typed.costs < 0n) return fail("INVALID_INPUT");
  const weighing = line.unit === "kg" ? line.weighing : null;
  if (stockAtCloseValue(line.cost, currentValue(line.onHand, weighing, price, typed.costs)).provision > 0n && !typed.reason) return fail("PROVISION_REASON_REQUIRED");
  return ok({ source: typed.source, price, costs: typed.costs, reason: typed.reason, weighing });
}

/** FC4: D 31322 / C 71311 at cost for the batches valued. Null when nothing is. */
export function yearEndBatches(batches: readonly BatchAtClose[]): Posting | null {
  const total = batches.reduce((s, b) => s + b.cost, 0n);
  if (total === 0n) return null;
  return { journal: "OD", label: "Encours de production : animaux", lines: [{ account: IN_PROGRESS, debit: total, credit: 0n }, { account: IN_PROGRESS_VARIATION, debit: 0n, credit: total }] };
}
