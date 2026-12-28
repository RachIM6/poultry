import { describe, expect, it } from "vitest";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { chartOf } from "@/modules/finance/domain/chart";
import { inChart, postingOf, samePosting } from "@/modules/finance/domain/posting";
import type { AccountRow } from "@/modules/finance/schema";

const day = "2026-03-02" as FarmDay;
const acc = (chart: "cgnc" | "pca", number: string, parent: string | null, fallback: string | null = null): AccountRow => ({ chart, number, label: number, parent, fallback });
const all = [
  acc("cgnc", "6", null), acc("cgnc", "61", "6"), acc("cgnc", "612", "61"), acc("cgnc", "6121", "612"), acc("cgnc", "6122", "612"),
  acc("pca", "61212", "6121", "6121"), acc("pca", "612121", "61212", "6121"), acc("pca", "612122", "61212", "6121"), acc("pca", "612123", "61212", "6121"),
  acc("cgnc", "4", null), acc("cgnc", "4411", "4"), acc("cgnc", "5", null), acc("cgnc", "5161", "5"),
];
const everything = chartOf(all, "cgnc", ["pca"]);
const cgncOnly = chartOf(all, "cgnc", []);

describe("default posting rules (SPEC-finance FN6)", () => {
  it("posts a feed purchase on credit: D 612122 / C 4411", () => {
    expect(postingOf({ type: "purchase", id: "p", day, itemKind: "feed", amount: 900_000n, paid: 0n })?.lines).toEqual([
      { account: "612122", debit: 900_000n, credit: 0n },
      { account: "4411", debit: 0n, credit: 900_000n },
    ]);
  });

  it("splits a purchase paid in part at once between the supplier and the cash box", () => {
    expect(postingOf({ type: "purchase", id: "p", day, itemKind: "vaccine", amount: 900_000n, paid: 300_000n })?.lines).toEqual([
      { account: "612123", debit: 900_000n, credit: 0n },
      { account: "4411", debit: 0n, credit: 600_000n },
      { account: "5161", debit: 0n, credit: 300_000n },
    ]);
  });

  it("takes the paid part from where it was paid: bank for a transfer or an issued cheque, 4415 for a bill", () => {
    const paidFrom = (method: string) => postingOf({ type: "purchase", id: "p", day, itemKind: "feed", amount: 900_000n, paid: 300_000n, method })?.lines.at(-1);
    expect(paidFrom("transfer")).toEqual({ account: "5141", debit: 0n, credit: 300_000n });
    expect(paidFrom("cheque")?.account).toBe("5141");
    expect(paidFrom("bill")?.account).toBe("4415");
    expect(paidFrom("cash")?.account).toBe("5161");
  });

  // FQ26 (T128): packaging by its use, on the CGNC sub-accounts of 6123 (the same in both charts)
  it("posts a packaging purchase on 61231 (lost) or 61232 (recoverable non identifiable)", () => {
    for (const [itemKind, account] of [["packaging_lost", "61231"], ["packaging_returnable", "61232"]]) {
      expect(postingOf({ type: "purchase", id: "p", day, itemKind, amount: 30_000n, paid: 30_000n })?.lines, itemKind).toEqual([
        { account, debit: 30_000n, credit: 0n },
        { account: "5161", debit: 0n, credit: 30_000n },
      ]);
    }
  });

  // FN6 (T143): « Vaccine / medicine / disinfectant purchase | 612123 »; "other" stays on 61221
  it("posts a disinfectant purchase on 612123, as vaccines and medicines; other on 61221", () => {
    const charged = (itemKind: string) => postingOf({ type: "purchase", id: "p", day, itemKind, amount: 50_000n, paid: 0n })?.lines;
    for (const [itemKind, account] of [["disinfectant", "612123"], ["vaccine", "612123"], ["medicine", "612123"], ["other", "61221"]]) {
      expect(charged(itemKind), itemKind).toEqual([
        { account, debit: 50_000n, credit: 0n },
        { account: "4411", debit: 0n, credit: 50_000n },
      ]);
    }
    expect(inChart(postingOf({ type: "purchase", id: "p", day, itemKind: "disinfectant", amount: 100n, paid: 0n })!, everything, cgncOnly)?.lines[0].account).toBe("6121"); // FQ29
  });

  it("posts the chicks bought at placement: D 612121 / C 4411", () => {
    expect(postingOf({ type: "chicks", id: "b", day, amount: 4_400_000n })?.lines.map((l) => l.account)).toEqual(["612121", "4411"]);
  });

  it("posts nothing for a zero amount", () => {
    expect(postingOf({ type: "chicks", id: "b", day, amount: 0n })).toBeNull();
  });

  it("maps to the CGNC accounts when the PCA is off (FN2)", () => {
    const feed = postingOf({ type: "purchase", id: "p", day, itemKind: "feed", amount: 100n, paid: 0n })!;
    expect(inChart(feed, everything, cgncOnly)?.lines.map((l) => l.account)).toEqual(["6121", "4411"]);
    const vet = postingOf({ type: "purchase", id: "p", day, itemKind: "medicine", amount: 100n, paid: 0n })!;
    expect(inChart(vet, everything, cgncOnly)?.lines.map((l) => l.account)).toEqual(["6121", "4411"]); // FQ29 (T128): with the feed
    expect(inChart(feed, everything, everything)?.lines.map((l) => l.account)).toEqual(["612122", "4411"]);
  });

  it("posts a live-bird sale to the buyer, with what was received at once (FN6)", () => {
    const sale = (method: string, paid: bigint) => postingOf({ type: "sale", id: "s", day, amount: 1_000_000n, paid, method });
    expect(sale("credit", 0n)).toEqual({ journal: "VT", label: "Vente", lines: [{ account: "3421", debit: 1_000_000n, credit: 0n }, { account: "712121", debit: 0n, credit: 1_000_000n }] });
    expect(sale("cheque", 600_000n)?.lines.slice(2)).toEqual([{ account: "51111", debit: 600_000n, credit: 0n }, { account: "3421", debit: 0n, credit: 600_000n }]);
    expect(sale("bill", 600_000n)?.lines[2].account).toBe("3425");
    expect(sale("cash", 1_000_000n)?.lines[2].account).toBe("5161");
    expect(postingOf({ type: "receipt", id: "p", day, amount: 5n, method: "transfer" })).toMatchObject({ journal: "BQ", lines: [{ account: "5141", debit: 5n }, { account: "3421", credit: 5n }] });
  });

  it("posts an egg sale to 71213, 7121 without the PCA; a per-head sale like a live one (SPEC-m3 V8)", () => {
    const withEggs = chartOf([...all, acc("cgnc", "7", null), acc("cgnc", "71", "7"), acc("cgnc", "712", "71"), acc("cgnc", "7121", "712"), acc("pca", "71213", "7121", "7121"), acc("pca", "712121", "7121", "7121"), acc("cgnc", "3421", "4")], "cgnc", ["pca"]);
    const plain = chartOf([...all, acc("cgnc", "7", null), acc("cgnc", "71", "7"), acc("cgnc", "712", "71"), acc("cgnc", "7121", "712"), acc("pca", "71213", "7121", "7121"), acc("cgnc", "3421", "4")], "cgnc", []);
    const eggs = postingOf({ type: "sale", id: "s", day, amount: 49_500n, paid: 0n, method: "credit", kind: "eggs" })!;
    expect(eggs).toMatchObject({ label: "Vente d’œufs", lines: [{ account: "3421", debit: 49_500n }, { account: "71213", credit: 49_500n }] });
    expect(inChart(eggs, withEggs, withEggs)?.lines.map((l) => l.account)).toEqual(["3421", "71213"]);
    expect(inChart(eggs, withEggs, plain)?.lines.map((l) => l.account)).toEqual(["3421", "7121"]);
    expect(postingOf({ type: "sale", id: "s", day, amount: 79_000n, paid: 0n, method: "credit", kind: "perHead" })?.lines[1].account).toBe("712121");
  });

  it("follows a received cheque or bill (FN11): cashed D 5141 / C 51111, unpaid D 3424, remitted D 51112 / C 51111 or D 51132 / C 3425", () => {
    const step = (kind: "cheque" | "bill", from: string, to: string) => postingOf({ type: "instrument", id: "i", day, amount: 600_000n, kind, from, to })?.lines.map((l) => [l.account, l.debit, l.credit]);
    expect(step("cheque", "in_portfolio", "cashed")).toEqual([["5141", 600_000n, 0n], ["51111", 0n, 600_000n]]);
    expect(step("cheque", "in_portfolio", "unpaid")).toEqual([["3424", 600_000n, 0n], ["51111", 0n, 600_000n]]);
    expect(step("cheque", "in_portfolio", "remitted")).toEqual([["51112", 600_000n, 0n], ["51111", 0n, 600_000n]]);
    expect(step("cheque", "remitted", "cashed")).toEqual([["5141", 600_000n, 0n], ["51112", 0n, 600_000n]]);
    expect(step("bill", "in_portfolio", "remitted")).toEqual([["51132", 600_000n, 0n], ["3425", 0n, 600_000n]]);
    expect(step("bill", "remitted", "cashed")).toEqual([["5141", 600_000n, 0n], ["51132", 0n, 600_000n]]);
    expect(step("bill", "remitted", "unpaid")).toEqual([["3424", 600_000n, 0n], ["51132", 0n, 600_000n]]);
  });

  it("tells a change that leaves the books alone from one that doesn't", () => {
    const lines = [{ account: "612121", debit: 5n, credit: 0n }, { account: "4411", debit: 0n, credit: 5n }];
    expect(samePosting({ day, lines }, { day, lines: [...lines].reverse() })).toBe(true);
    expect(samePosting({ day, lines }, { day: "2026-03-03", lines })).toBe(false);
    expect(samePosting({ day, lines }, { day, lines: [{ ...lines[0], debit: 6n }, { ...lines[1], credit: 6n }] })).toBe(false);
  });
});

describe("home consumption (SPEC-finance FC7, FQ11)", () => {
  const taken = (takenBy: "exploitant" | "associate" | "employee", individual: boolean) =>
    postingOf({ type: "consumption", id: "c", day, amount: 30_000n, takenBy, individual })?.lines.map((l) => [l.account, l.debit, l.credit]);

  it("debits the individual exploitant's 1117 Capital personnel, another legal form's 4463, against 7140", () => {
    expect(taken("exploitant", true)).toEqual([["1117", 30_000n, 0n], ["7140", 0n, 30_000n]]);
    expect(taken("exploitant", false)).toEqual([["4463", 30_000n, 0n], ["7140", 0n, 30_000n]]);
    expect(taken("associate", true)?.[0][0]).toBe("4463");
    expect(taken("employee", false)?.[0][0]).toBe("61713");
  });
});

describe("VAT (SPEC-finance FN9)", () => {
  const purchase = { type: "purchase", id: "p", day, itemKind: "feed", amount: 1_200_000n, paid: 200_000n, vat: 200_000n } as const;
  const sale = { type: "sale", id: "s", day, amount: 1_100_000n, paid: 0n, method: "credit", vat: 100_000n } as const;

  it("puts a registered entity's recoverable VAT on 34552, the rest on the charge", () => {
    expect(postingOf(purchase, true)?.lines).toEqual([
      { account: "612122", debit: 1_000_000n, credit: 0n },
      { account: "34552", debit: 200_000n, credit: 0n },
      { account: "4411", debit: 0n, credit: 1_000_000n },
      { account: "5161", debit: 0n, credit: 200_000n },
    ]);
  });

  it("puts a registered entity's collected VAT on 4455, the rest on the sale", () => {
    expect(postingOf(sale, true)?.lines).toEqual([
      { account: "3421", debit: 1_100_000n, credit: 0n },
      { account: "712121", debit: 0n, credit: 1_000_000n },
      { account: "4455", debit: 0n, credit: 100_000n },
    ]);
  });

  it("keeps the whole total on the charge or the sale when the entity is not registered (the default)", () => {
    expect(postingOf(purchase)?.lines[0]).toEqual({ account: "612122", debit: 1_200_000n, credit: 0n });
    expect(postingOf(sale)?.lines.map((l) => l.account)).toEqual(["3421", "712121"]);
  });

  it("posts no VAT line when the invoice has none", () => {
    expect(postingOf({ ...sale, vat: 0n }, true)?.lines.map((l) => l.account)).toEqual(["3421", "712121"]);
  });

  // FC6: "D 23711 (+ D 34551 for the VAT, FN9)". A placement's VAT comes on top of the chicks' price: the debt is both.
  const chicks = { type: "chicks", id: "b", day, amount: 4_500_000n, vat: 900_000n } as const;

  it("puts a placement's VAT on 34552 (chicks, a charge) or 34551 (point-of-lay hens, an asset), the debt on top", () => {
    expect(postingOf(chicks, true)?.lines).toEqual([
      { account: "612121", debit: 4_500_000n, credit: 0n },
      { account: "34552", debit: 900_000n, credit: 0n },
      { account: "4411", debit: 0n, credit: 5_400_000n },
    ]);
    expect(postingOf({ ...chicks, layers: true }, true, true)?.lines).toEqual([
      { account: "23711", debit: 4_500_000n, credit: 0n },
      { account: "34551", debit: 900_000n, credit: 0n },
      { account: "4481", debit: 0n, credit: 5_400_000n },
    ]);
  });

  it("posts point-of-lay hens under the simplified method as chicks: their VAT recovered on the charges (34552)", () => {
    expect(postingOf({ ...chicks, layers: true }, true, false)?.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ["612121", 4_500_000n, 0n],
      ["34552", 900_000n, 0n],
      ["4411", 0n, 5_400_000n],
    ]);
  });

  it("keeps a placement's VAT in the cost when the entity is not registered, and posts none when there is none", () => {
    expect(postingOf(chicks)?.lines).toEqual([{ account: "612121", debit: 5_400_000n, credit: 0n }, { account: "4411", debit: 0n, credit: 5_400_000n }]);
    expect(postingOf({ ...chicks, layers: true }, false, true)?.lines.map((l) => [l.account, l.debit + l.credit])).toEqual([["23711", 5_400_000n], ["4481", 5_400_000n]]);
    expect(postingOf({ ...chicks, vat: undefined }, true)?.lines.map((l) => l.account)).toEqual(["612121", "4411"]);
  });
});

describe("supplier payments (SPEC-finance FN6)", () => {
  const pay = (method: string) => postingOf({ type: "supplierPayment", id: "p", day, amount: 250_000n, method });
  it.each([
    ["cash", "CA", "5161"],
    ["transfer", "BQ", "5141"],
    ["cheque", "BQ", "5141"], // on the issue date
    ["bill", "OD", "4415"], // the accepted bill replaces the supplier debt
  ])("%s: D 4411 / C %s in %s", (method, journal, account) => {
    expect(pay(method)).toEqual({ journal, label: "Paiement fournisseur", lines: [{ account: "4411", debit: 250_000n, credit: 0n }, { account, debit: 0n, credit: 250_000n }] });
  });
});

describe("pay (SPEC-m4 WF10, WF12; accounts to confirm with the accountant)", () => {
  it("pays an advance from the cash box: D 3431 / C 5161", () => {
    expect(postingOf({ type: "advance", id: "a", day, amount: 50_000n })).toEqual({ journal: "CA", label: "Avance sur salaire", lines: [{ account: "3431", debit: 50_000n, credit: 0n }, { account: "5161", debit: 0n, credit: 50_000n }] });
  });

  it("books a validated month: gross on 61711, advances back off 3431, the net owed on 4432", () => {
    expect(postingOf({ type: "pay", id: "p", day, gross: 400_000n, advances: 50_000n, employeeContribution: null, employerContribution: null, net: 350_000n })).toEqual({
      journal: "OD",
      label: "Paie du mois",
      lines: [{ account: "61711", debit: 400_000n, credit: 0n }, { account: "3431", debit: 0n, credit: 50_000n }, { account: "4432", debit: 0n, credit: 350_000n }],
    });
  });

  it("pays the month's net from the cash box or the bank: D 4432 / C 5161 or 5141", () => {
    expect(postingOf({ type: "wagesPaid", id: "w", day, amount: 350_000n, from: "cash" })).toMatchObject({ journal: "CA", lines: [{ account: "4432", debit: 350_000n }, { account: "5161", credit: 350_000n }] });
    expect(postingOf({ type: "wagesPaid", id: "w", day, amount: 350_000n, from: "bank" })).toMatchObject({ journal: "BQ", lines: [{ account: "4432" }, { account: "5141" }] });
  });

  it("takes back only the advances the pay covers when they exceed it: the rest stays owed on 3431, the entry balances", () => {
    // 100,00 earned, 150,00 advanced: net −50,00 (payFor), nothing owed to the worker
    expect(postingOf({ type: "pay", id: "p", day, gross: 10_000n, advances: 15_000n, employeeContribution: null, employerContribution: null, net: -5_000n })?.lines).toEqual([
      { account: "61711", debit: 10_000n, credit: 0n },
      { account: "3431", debit: 0n, credit: 10_000n },
    ]);
  });

  it("FQ14: the accountant's example, 955,00 recovered off 3431 and 45,00 to the CNSS, nothing owed on 4432; it balances", () => {
    // payFor: 1 000,00 gross, 45,00 employee contribution, 1 000,00 advanced → 955,00 recovered, net 0, 45,00 still owed
    expect(postingOf({ type: "pay", id: "p", day, gross: 100_000n, advances: 95_500n, employeeContribution: 4_500n, employerContribution: null, net: 0n })?.lines).toEqual([
      { account: "61711", debit: 100_000n, credit: 0n },
      { account: "3431", debit: 0n, credit: 95_500n },
      { account: "4441", debit: 0n, credit: 4_500n },
    ]);
  });

  it("adds the CNSS contributions once the rates are entered: employee's off the net, employer's on 61741", () => {
    expect(postingOf({ type: "pay", id: "p", day, gross: 400_000n, advances: 0n, employeeContribution: 18_000n, employerContribution: 85_000n, net: 382_000n })?.lines).toEqual([
      { account: "61711", debit: 400_000n, credit: 0n },
      { account: "4441", debit: 0n, credit: 18_000n },
      { account: "4432", debit: 0n, credit: 382_000n },
      { account: "61741", debit: 85_000n, credit: 0n },
      { account: "4441", debit: 0n, credit: 85_000n },
    ]);
  });
});

describe("manure sold (SPEC-m2-compliance BS7, SPEC-finance §9 T135)", () => {
  const sold = (over: object = {}) => postingOf({ type: "manureSale", id: "r", day, amount: 150_000n, method: "cash", ...over });

  it("posts the money received at once on the cash box or the bank against 71213, in CA or BQ, no buyer", () => {
    expect(sold()).toEqual({ journal: "CA", label: "Vente de fumier", lines: [{ account: "5161", debit: 150_000n, credit: 0n }, { account: "71213", debit: 0n, credit: 150_000n }] });
    expect(sold({ method: "transfer", treasuryId: "bank-b" })?.lines).toEqual([{ account: "5141", debit: 150_000n, credit: 0n, treasuryId: "bank-b" }, { account: "71213", debit: 0n, credit: 150_000n }]);
    expect(sold({ method: "transfer" })?.journal).toBe("BQ");
  });

  it("posts nothing without an amount (not sold, or a worker's sale not priced yet) or for money not received at once", () => {
    expect(sold({ amount: 0n })).toBeNull();
    expect(sold({ method: "cheque" })).toBeNull();
    expect(sold({ method: "credit" })).toBeNull();
  });

  it("posts no VAT, even for a registered entity (FN9: its treatment is FQ34's)", () => {
    expect(postingOf({ type: "manureSale", id: "r", day, amount: 150_000n, method: "cash" }, true)?.lines).toHaveLength(2);
  });

  it("lands on 7121 with the PCA off, as the eggs (FN2)", () => {
    const rows = [acc("cgnc", "7", null), acc("cgnc", "71", "7"), acc("cgnc", "712", "71"), acc("cgnc", "7121", "712"), acc("pca", "71213", "7121", "7121"), acc("cgnc", "5", null), acc("cgnc", "5161", "5")];
    expect(inChart(sold()!, chartOf(rows, "cgnc", ["pca"]), chartOf(rows, "cgnc", []))?.lines.map((l) => l.account)).toEqual(["5161", "7121"]);
  });
});
