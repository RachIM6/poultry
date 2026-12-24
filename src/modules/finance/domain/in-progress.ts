import { divHalfUp } from "@/lib/kernel/money";

// SPEC-finance FC4, FQ19 (T129; the accountant's opinion of 2026-12-16): a meat batch in progress at the close carries
// its cost by weight between the birds present and those sold before when it can, and leaves out the cost the birds of
// an exceptional mortality carried up to their death (PCA p. 43: « les pertes et gaspillages accidentels ou exceptionnels »).

/**
 * PCA p. 41: a cost « diminué des taxes légalement récupérables telle la TVA "déductible" ». A batch's share of a shared
 * expense, without the VAT a registered entity recovers on it: in the expense's proportion, share × (amount − VAT) ÷
 * amount, half up.
 */
export const shareWithoutVat = (part: bigint, amount: bigint, vat: bigint) => (vat > 0n && amount > 0n ? divHalfUp(part * (amount - vat), amount) : part);

export type Weighing = { count: number; totalGrams: number };
/** The birds sold before the day; `grams`: their farm weight, null when a sale has none (sold by the head). */
export type Sold = { birds: number; grams: number | null };
/**
 * How the cost is split between the birds present and the birds sold: "head" when none was sold (all to the present),
 * "weight", else per head for want of a weighing of the present birds ("noWeighing") or of a sale's weight ("noSaleWeight").
 */
export type Split = "head" | "weight" | "noWeighing" | "noSaleWeight";

export function splitOf(sold: Sold, weighing: Weighing | null): Split {
  if (sold.birds <= 0) return "head";
  if (sold.grams === null || sold.grams <= 0) return "noSaleWeight";
  if (!weighing || weighing.count <= 0 || weighing.totalGrams <= 0) return "noWeighing";
  return "weight";
}

/**
 * §7 `carried`: the part of `cost` that `birds` of the `present` ones carry, the `sold` ones having left before. By
 * weight, the present birds at the weighing's average: cost × birds × total g ÷ (present × total g + sold g × count);
 * otherwise per head: cost × birds ÷ (present + sold). Half up once.
 */
export function carried(cost: bigint, birds: number, present: number, sold: Sold, weighing: Weighing | null): bigint {
  if (cost <= 0n || birds <= 0) return 0n;
  if (splitOf(sold, weighing) !== "weight") return divHalfUp(cost * BigInt(birds), BigInt(present + sold.birds));
  const [grams, count] = [BigInt(weighing!.totalGrams), BigInt(weighing!.count)];
  return divHalfUp(cost * BigInt(birds) * grams, BigInt(present) * grams + BigInt(sold.grams!) * count);
}

/** A day of exceptional mortality: its dead, the birds on hand at its end, those sold by then, the last weighing by then and the cost engaged by then. */
export type ExceptionalDay = { day: string; dead: number; onHand: number; sold: Sold; weighing: Weighing | null; engaged: bigint };

/**
 * §7 `exceptionalCost`: day after day, what the dead carried on their day, with the close's own split (`carried`), of
 * the cost engaged by then less what earlier days already left out; they count among the present birds that day.
 */
export const exceptionalCost = (days: readonly ExceptionalDay[]) =>
  [...days].sort((a, b) => a.day.localeCompare(b.day)).reduce((out, d) => out + carried(d.engaged - out, d.dead, d.onHand + d.dead, d.sold, d.weighing), 0n);
