import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AccountsFile } from "@/modules/finance/schema";
import { chartOf, postingAccount, rollUp } from "@/modules/finance";
import { operationAccounts } from "@/modules/finance/domain/operations";
import { POSTED_ACCOUNTS } from "@/modules/finance/domain/posting";
import { EXPENSE_ACCOUNTS } from "@/modules/finance/domain/treasury";
import { ASSET_ACCOUNTS, ASSET_DEBTS, ASSET_VAT_RECOVERABLE, DEPRECIATION_CHARGES, DISPOSAL_PROCEEDS, LONG_TERM_ASSET_DEBTS, NET_BOOK_VALUE_DISPOSED } from "@/modules/finance/domain/assets";
import { ACCRUED_INTEREST, LOAN_INTEREST, LOANS } from "@/modules/finance/domain/loans";
import { SUBSIDIES_RECEIVED, SUBSIDIES_RELEASED, SUBSIDY_RECEIVABLE, SUBSIDY_RELEASE } from "@/modules/finance/domain/subsidies";
import * as hens from "@/modules/finance/domain/hens";
import { EGGS_STOCK, EGGS_VARIATION, IN_PROGRESS, IN_PROGRESS_PROVISION, IN_PROGRESS_VARIATION, PROVISION_CHARGE, PROVISION_REVERSAL, STOCK_ACCOUNTS, STOCK_PROVISION } from "@/modules/finance/domain/stocks";

const seed = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
const everything = chartOf(seed.accounts, "cgnc", ["pca"]);
const withPca = everything;
const cgncOnly = chartOf(seed.accounts, "cgnc", []);

// Every account of SPEC-finance FN6's default posting rules, until T30 turns them into PostingRule rows.
// [rule account, account posted with PCA off (FN2's "CGNC parent" column)]
const RULE_ACCOUNTS: [string, string][] = [
  ["612121", "6121"], ["612122", "6121"], ["612123", "6121"], // FQ29: vet products with the feed, 6121
  ["61231", "61231"], ["61232", "61232"], // FQ26: packaging by its use
  ["61221", "6122"], ["61223", "6122"], ["612511", "6125"], ["612512", "6125"], ["612612", "6126"],
  ["712121", "7121"], ["712128", "7121"], ["71213", "7121"],
  ["4411", "4411"], ["4415", "4415"], ["4463", "4463"],
  ["3421", "3421"], ["3424", "3424"], ["3425", "3425"], ["3431", "3431"],
  ["51111", "51111"], ["51112", "51112"], ["51132", "51132"], ["5115", "5115"], ["5141", "5141"], ["5161", "5161"],
  ["613651", "61365"], ["61341", "61341"], ["61343", "61343"], ["61345", "61345"], ["61348", "61348"], // FQ24 (T128)
  ["61473", "61473"], ["34552", "34552"],
  ["61711", "61711"], ["61713", "61713"], ["61741", "61741"], ["4432", "4432"], ["4441", "4441"],
];

describe("charts of accounts (SPEC-finance FN2, ADR-010 §2)", () => {
  it("has every account the default posting rules use, in both charts they target", () => {
    for (const [account, withoutPca] of RULE_ACCOUNTS) {
      expect(postingAccount(account, everything, withPca), account).toBe(account);
      expect(postingAccount(account, everything, cgncOnly), account).toBe(withoutPca);
    }
  });

  it("rolls up through the explicit parent: 612122 → 61212 → 6121 → 612 → 61 → 6", () => {
    expect(rollUp("612122", withPca)).toEqual(["612122", "61212", "6121", "612", "61", "6"]);
    expect(rollUp("712121", withPca)).toEqual(["712121", "71212", "7121", "712", "71", "7"]);
  });

  it("is a tree: every parent exists in the same charts, every account reaches its class", () => {
    for (const a of seed.accounts) {
      const path = rollUp(a.number, a.chart === "cgnc" ? cgncOnly : withPca);
      expect(path.at(-1), a.number).toBe(a.number[0]);
    }
    expect(new Set(seed.accounts.map((a) => `${a.chart}:${a.number}`)).size).toBe(seed.accounts.length);
  });

  it("keeps PCA accounts out of a chart without the overlay", () => {
    expect(cgncOnly.has("612122")).toBe(false);
    expect(() => rollUp("612122", cgncOnly)).toThrow();
  });

  // The official PCA nests 612123 under 61212 → 6121; without the PCA, FN2 posts vet products to 6121 as well (FQ29).
  it("keeps the official tree for roll-ups and FN2's fallback for posting", () => {
    expect(rollUp("612123", withPca)).toEqual(["612123", "61212", "6121", "612", "61", "6"]);
    expect(postingAccount("612123", everything, cgncOnly)).toBe("6121");
  });

  it("has a fallback in the base chart for every overlay account", () => {
    for (const a of seed.accounts.filter((x) => x.chart !== "cgnc")) expect(cgncOnly.has(a.fallback ?? ""), a.number).toBe(true);
  });
  // Checked against the CGNC Tome I (docs/sources, SPEC-finance §9): numbers it doesn't have are PCA additions,
  // except 3132, kept in the base chart so the lines posted there before FQ25's answer still roll up (§9 T126).
  // 6187 and 7187 fall back to the accountant's CGNC accounts (FQ25, the accountant's opinion of 2026-12-16).
  it("tags as PCA the numbers the CGNC doesn't have, with their CGNC parent (or FQ25's account) as fallback", () => {
    for (const [number, parent] of [["1136", "113"], ["1353", "135"], ["1602", "160"], ["2317", "231"], ["3153", "315"], ["3917", "391"], ["6187", "6513"], ["7162", "716"], ["7164", "716"], ["7187", "7513"]]) {
      expect(cgncOnly.has(number), number).toBe(false);
      expect(withPca.get(number)?.fallback, number).toBe(parent);
    }
    expect(cgncOnly.has("7385")).toBe(true); // printed p. 308, read "1385" by the OCR
  });
  // CGNC scan p. 296 subdivides 6193 into 61931–61935 and 61938; PCA pp. 123–124 adds 61936 and 61937.
  it("subdivides 6193 as the CGNC does, the PCA's plantations and animals landing on 61938 without the PCA", () => {
    expect([...cgncOnly.values()].filter((a) => a.parent === "6193").map((a) => a.number)).toEqual(["61931", "61932", "61933", "61934", "61935", "61938"]);
    for (const number of ["61936", "61937"]) {
      expect(cgncOnly.has(number), number).toBe(false);
      expect(postingAccount(number, everything, cgncOnly), number).toBe("61938");
    }
  });
  // FN4 sweep (SPEC-finance §9 "Decided defaults"): the CGNC sub-accounts of the rule accounts, as printed (scan pages).
  it("subdivides the rule accounts the CGNC subdivides, as it prints them", () => {
    const children = (parent: string) => [...cgncOnly.values()].filter((a) => a.parent === parent).map((a) => a.number);
    const printed: [string, string[]][] = [
      ["2332", ["23321", "23324"]], // p. 266
      ["2832", ["28321", "28323", "28325", "28327", "28328"]], // p. 271
      ["2833", ["28331", "28332", "28333", "28338"]], // pp. 271–272
      ["2835", ["28351", "28352", "28355", "28356", "28358"]], // p. 272
      ["3451", ["34511", "34512", "34513"]], ["3455", ["34551", "34552"]], // p. 279
      ["5111", ["51111", "51112"]], ["5113", ["51131", "51132"]], // p. 286
      ["6123", ["61231", "61232", "61233"]], // T128 (FQ26): OCR lines 1615–1620
      ["6134", ["61341", "61343", "61345", "61348"]], // p. 291; T128 (FQ24)
      ["6136", ["61361", "61365", "61367"]], // T128 (FQ24): OCR lines 1735–1743
      ["6147", ["61471", "61472", "61473"]], // p. 293
      ["6171", ["61711", "61712", "61713", "61714", "61715"]], ["6174", ["61741", "61742", "61743", "61744", "61745"]], // p. 294
      ["6191", ["61911", "61912"]], // p. 295
      ["6192", ["61921", "61922", "61923", "61928"]], ["6194", ["61942", "61943"]], ["6195", ["61955", "61957"]], // p. 296
      ["6196", ["61961", "61964"]], ["6198", ["61981", "61984"]], // p. 297
      ["6311", ["63111", "63113", "63114", "63115", "63118"]], // p. 298
      ["7131", ["71311", "71312", "71317"]], ["7132", ["71321", "71322", "71327"]], // p. 305
      ["7197", ["71971", "71972", "71973", "71975", "71976", "71978"]], ["7198", ["71981", "71984"]], // p. 307
    ];
    for (const [parent, subs] of printed) expect(children(parent), parent).toEqual(subs);
    // FQ24 (the accountant's opinion of 2026-12-16): kept without sub-account, as CGNC t. I, p. 126 allows.
    for (const leaf of ["3121", "5161", "3421", "3424", "4411"]) expect(children(leaf), leaf).toEqual([]);
  });
  it("gives every operation of the chart screen an account in both charts (F-Chart)", () => {
    for (const row of operationAccounts(seed.accounts)) expect([row.op, row.pca?.number, row.cgnc?.number].every(Boolean), row.op).toBe(true);
  });

  // T100: the accounts SPEC-finance §5 names, with the label printed in the PCA nomenclature (docs/sources).
  it("has every account SPEC-finance §5 names, with its printed label (T100)", () => {
    const named: [string, string][] = [
      ["1191", "Résultat net de l’exercice (créditeur)"], ["1199", "Résultat net de l’exercice (débiteur)"],
      ["1311", "Subventions d’investissement reçues"], ["1319", "Subventions d’investissement inscrites au compte de produits et charges"],
      ["1481", "Emprunts auprès des établissements de crédit"], ["1486", "Fournisseurs d’immobilisations"], // FQ23
      ["2311", "Terrains nus"], ["2312", "Terrains aménagés"], ["23211", "Bâtiments d’exploitation"],
      ["233111", "Installations techniques Agricoles sur sol propre"], ["233112", "Installations techniques Agricoles sur terrain d’autrui"],
      ["2332", "Matériel et outillage"], ["2340", "Matériel de transport"],
      ["2351", "Mobilier de bureau"], ["2352", "Matériel de bureau"], ["2355", "Matériel informatique"],
      ["23711", "Animaux Reproducteurs Adultes"], ["23712", "Animaux Reproducteurs Jeunes de Renouvellement"], ["23962", "Immobilisations en cours - animaux"],
      ["2832", "Amortissements des constructions"], ["2833", "Amortissements des installations techniques, matériel et outillage"],
      ["2834", "Amortissements du matériel de transport"], ["2835", "Amortissements du mobilier, matériel de bureau et aménagements divers"],
      ["28371", "Amortissements des animaux reproducteurs"],
      ["3121", "Matières premières"], ["31221", "Matières consommables"], ["31223", "Combustibles"], ["3123", "Emballages"],
      ["31322", "Animaux"], ["3152", "Produits finis (d’animaux)"],
      ["34511", "Subventions d’investissement à recevoir"], // T122 (FQ17)
      ["3455", "État – TVA récupérable"], // seeded before T100: typographic differences only (§9)
      ["3912", "Provisions pour dépréciation des matières et fournitures"], ["3913", "Provisions pour dépréciation des produits en cours"],
      ["4463", "Comptes courants des associés créditeurs"], ["4481", "Dettes sur acquisition d’immobilisations"],
      ["4493", "Intérêts courus et non échus à payer"], // FQ16
      ["5141", "Banques (soldes débiteurs)"], ["5161", "Caisses"],
      ["612121", "Achats d’Animaux"], ["612412", "Variation des stocks de matières premières Agricoles – Animaux"],
      ["61242", "Variation des stocks de Matières et Fournitures consommables"], ["61243", "Variation des stocks d’emballage"],
      ["6147", "Services bancaires"], ["6171", "Rémunération du personnel"],
      ["6193", "Dotations d’exploitation aux amortissements des immobilisations corporelles"],
      ["61932", "D.E.A. des constructions"], ["61933", "D.E.A. des installations techniques, matériel et outillage"],
      ["61934", "D.E.A. du matériel de transport"], ["61935", "D.E.A. des mobilier, matériel de bureau et aménagements divers"],
      ["61937", "D.E.A des Animaux"], ["61938", "D.E.A. des autres immobilisations corporelles"],
      ["6196", "Dotations d’exploitation aux provisions pour dépréciations de l’actif circulant"],
      ["6311", "Intérêts des emprunts et dettes"], ["6513", "VNA des immobilisations corporelles cédées"],
      ["712121", "Ventes d’animaux"], ["71213", "Ventes de produits d’animaux"],
      ["7131", "Variation des stocks de produits en cours"], ["7132", "Variation des stocks de biens produits"],
      ["7140", "Production Autoconsommée"], ["71431", "Immobilisations corporelles agricoles produites"],
      ["7151", "Variation d’inventaire : Animaux reproducteurs immobilisés Adulte"],
      ["7152", "Variation d’inventaire : Animaux reproducteurs immobilisés Jeunes de renouvellement"],
      ["7187", "Produits de cessions courantes d’éléments d’actif"], ["7196", "Reprises sur provisions pour dépréciation de l’actif circulant"],
      ["7513", "Produits des cessions des immobilisations corporelles"], ["7577", "Reprises sur subventions d’investissement de l’exercice"],
    ];
    for (const [number, label] of named) expect(withPca.get(number)?.label, number).toBe(label);
  });

  // FN4 refuses a line on an account with sub-accounts, so a rule's account must stay a leaf in the chart it posts to.
  // FQ24 keeps 3421, 3424, 4411, 3121 and 5161 without sub-account; 6134 and 6136 post to their leaves since T128;
  // every other rule account the CGNC subdivides posts to a leaf.
  it("keeps every account a posting rule uses a posting account, in both charts", () => {
    const parents = (chart: typeof withPca) => new Set([...chart.values()].map((a) => a.parent));
    // T102 (FC1): every asset and depreciation account of the categories, and the acquisition and disposal accounts.
    const assets = [...Object.values(ASSET_ACCOUNTS).flatMap((a) => [a.asset, a.depreciation ?? []].flat()), ...Object.values(DEPRECIATION_CHARGES), ASSET_DEBTS, LONG_TERM_ASSET_DEBTS, ASSET_VAT_RECOVERABLE, NET_BOOK_VALUE_DISPOSED, DISPOSAL_PROCEEDS];
    // T108 (FC5): the stock and variation accounts by kind, the provision and its reversal. T109 (FC4): the batches in progress.
    const stocks = [...Object.values(STOCK_ACCOUNTS).flatMap((a) => [a.stock, a.variation]), PROVISION_CHARGE, STOCK_PROVISION, PROVISION_REVERSAL, IN_PROGRESS, IN_PROGRESS_VARIATION, IN_PROGRESS_PROVISION];
    // The rule accounts no exported constant names: the FN6 rows above (in posting.ts: an employee's home consumption
    // 61713, a remitted cheque 51112, the pay's 4432 / 4441, an associate's 4463), 5115 (treasury transfers) and the
    // à-nouveaux' 1191 / 1199 (entry.ts).
    const unexported = [...RULE_ACCOUNTS.map(([account]) => account), "4463", "5115", "1191", "1199"];
    const rules = [...POSTED_ACCOUNTS.map((o) => o.account), ...Object.values(EXPENSE_ACCOUNTS), ...assets, LOANS, LOAN_INTEREST, ACCRUED_INTEREST, SUBSIDIES_RECEIVED, SUBSIDIES_RELEASED, SUBSIDY_RELEASE, SUBSIDY_RECEIVABLE, ...stocks, ...unexported]; // T105, T106, T122 (FC2): the loans' and subsidies'
    expect(rules).toEqual(expect.arrayContaining([
      "3421", "3424", "4411", "3121", "5161", // FQ24: kept without sub-account
      "613651", "61341", "61343", "61345", "61348", "61231", "61232", "31231", "31232", "61243", // T128: FQ24, FQ26
      "23111", "233111", "23321", "2358", "28321", "28323", "28331", "28332", "2834", "28351", "28358", "4481", "34551", "61932", "61934", "6513", "7513",
      "1481", "63111", "4493", "1486", "1311", "1319", "7577", "34511", "31221", "31223", "612412", "61242", "61961", "3912", "7196", "31322", "71311", "3913",
      "61473", "34552", "51111", "51112", "51132", "61711", "61713", "61741",
    ]));
    for (const account of rules) {
      expect(withPca.has(account), account).toBe(true);
      expect(parents(withPca).has(account), account).toBe(false);
      expect(parents(cgncOnly).has(postingAccount(account, everything, cgncOnly)), account).toBe(false);
    }
    // T109 (FC4), FQ25: with the PCA off, 31322 lands on 31311 Biens produits en cours; 71311 and 3913 are CGNC's.
    expect([IN_PROGRESS, IN_PROGRESS_VARIATION, IN_PROGRESS_PROVISION].map((a) => postingAccount(a, everything, cgncOnly))).toEqual(["31311", "71311", "3913"]);
    // T113 (FC5), FQ25: the eggs post in both charts, 3152 on 3151 Produits finis (groupe A) with the PCA off.
    for (const account of [EGGS_STOCK, EGGS_VARIATION]) expect(parents(withPca).has(account), account).toBe(false);
    expect([EGGS_STOCK, EGGS_VARIATION].map((a) => postingAccount(a, everything, cgncOnly))).toEqual(["3151", "71321"]);
    // T114, T115 (FC6), FQ25: the hens post in both charts (`hensMethodOf`: the classic method only with the PCA off).
    // 7151 / 7152 serve the PCA's simplified method alone, so they never post with the PCA off.
    const hensAccounts = [...Object.entries(hens).flatMap(([name, value]) => (name.startsWith("HENS_") && typeof value === "string" ? [value] : [])), ASSET_DEBTS];
    expect(hensAccounts.sort()).toEqual(["23711", "23712", "23962", "28371", "2937", "4481", "6187", "61937", "61943", "6513", "71431", "7151", "7152", "7187", "7194"]);
    for (const account of hensAccounts) {
      expect(withPca.has(account), account).toBe(true);
      expect(parents(withPca).has(account), account).toBe(false);
    }
    for (const account of hensAccounts.filter((a) => !["7151", "7152", "2937", "61943", "7194"].includes(a))) {
      expect(parents(cgncOnly).has(postingAccount(account, everything, cgncOnly)), account).toBe(false); // classic: a CGNC leaf
    }
    // FC7, FQ21: home consumption is credited to 7140 with the PCA, 7183 without (a leaf opened in poste 718).
    expect(parents(withPca).has("7140")).toBe(false);
    expect(postingAccount("7140", everything, cgncOnly)).toBe("7183");
  });

  // FQ25, the accountant's opinion of 2026-12-16: the CGNC account each PCA account posts to with the PCA off, through the
  // FN2 fallback (postingAccount); with the PCA on, the PCA account itself, as before. 7151 / 7152: none (PCA only).
  it.each([
    ["3152", "3151", "Produits finis (groupe A)"],
    ["31322", "31311", "Biens produits en cours"],
    ["7140", "7183", "Production autoconsommée"],
    ["23711", "2380", "Autres immobilisations corporelles"],
    ["23712", "2380", "Autres immobilisations corporelles"],
    ["28371", "2838", "Amortissements des autres immobilisations corporelles"],
    ["23962", "2398", "Autres immobilisations corporelles en cours"],
    ["7187", "7513", "Produits des cessions des immobilisations corporelles"],
    ["6187", "6513", "VNA des immobilisations corporelles cédées"],
  ])("posts %s on %s with the PCA off (FQ25), on itself with it", (pca, cgnc, label) => {
    expect(postingAccount(pca, everything, withPca)).toBe(pca);
    expect(postingAccount(pca, everything, cgncOnly)).toBe(cgnc);
    expect(cgncOnly.get(cgnc)).toMatchObject({ chart: "cgnc", label });
    expect([...cgncOnly.values()].some((a) => a.parent === cgnc), cgnc).toBe(false); // a posting account (FN4)
  });

  // The CGNC numbers the PCA relabels keep their PCA label with the overlay; without it, the CGNC's printed one.
  it("keeps the PCA's 3131, 31311 and 3151 with the PCA on, the CGNC's without it", () => {
    expect(["3131", "31311", "3151"].map((n) => withPca.get(n)?.label)).toEqual(["Avances aux cultures", "Avances aux cultures cycle long", "Produits finis (Végétaux)"]);
    expect(["3131", "31311", "3151"].map((n) => cgncOnly.get(n)?.label)).toEqual(["Biens en cours", "Biens produits en cours", "Produits finis (groupe A)"]);
  });

  // T108 (FC5, FQ1): the stock account follows the purchase's family in each chart (FN6: 6121 → 3121 / 61241x,
  // 6122 → 3122x / 61242, 6123 → 3123x / 61243), and with the PCA off each line lands on a CGNC posting account.
  // T128: vaccines and medicines (and disinfectants, T143) are 6121 → 3121 / 61241 with the PCA off too (FQ29); packaging by its use (FQ26).
  it("posts bought stock by kind to the purchase's family, on a 6124 leaf, and on CGNC leaves with the PCA off", () => {
    const op: Record<string, string> = { vaccine: "vetProducts", medicine: "vetProducts", disinfectant: "vetProducts", other: "litter", packaging_lost: "packagingLost", packaging_returnable: "packagingReturnable" };
    const charge = (kind: string) => POSTED_ACCOUNTS.find((o) => o.op === (op[kind] ?? kind))!.account; // other: as litter
    const rows = (pca: boolean) => {
      const chart = pca ? withPca : cgncOnly;
      return Object.entries(STOCK_ACCOUNTS).map(([kind, { stock, variation }]) => {
        const family = rollUp(postingAccount(charge(kind), everything, chart)!, chart).find((n) => ["6121", "6122", "6123"].includes(n));
        return [kind, family, postingAccount(stock, everything, chart), postingAccount(variation, everything, chart)];
      });
    };
    expect(rows(true)).toEqual([
      ["feed", "6121", "3121", "612412"],
      ["vaccine", "6121", "3121", "612412"],
      ["medicine", "6121", "3121", "612412"],
      ["disinfectant", "6121", "3121", "612412"],
      ["litter", "6122", "31221", "61242"],
      ["other", "6122", "31221", "61242"],
      ["gas", "6122", "31223", "61242"],
      ["packaging_lost", "6123", "31231", "61243"],
      ["packaging_returnable", "6123", "31232", "61243"],
    ]);
    expect(rows(false)).toEqual([
      ["feed", "6121", "3121", "61241"],
      ["vaccine", "6121", "3121", "61241"],
      ["medicine", "6121", "3121", "61241"],
      ["disinfectant", "6121", "3121", "61241"],
      ["litter", "6122", "31221", "61242"],
      ["other", "6122", "31221", "61242"],
      ["gas", "6122", "31223", "61242"],
      ["packaging_lost", "6123", "31231", "61243"],
      ["packaging_returnable", "6123", "31232", "61243"],
    ]);
  });

  // T128, the accountant's opinion of 2026-12-16: each rule's account with the PCA on and off, a leaf of that chart, with
  // the label the CGNC or the PCA prints (CGNC OCR lines 1067–1072, 1615–1630, 1710–1743; PCA pp. 66, 117).
  it.each([
    // [rule, the rule's account, with the PCA, its label, without it, its label]
    ["vet fee (FQ24)", EXPENSE_ACCOUNTS.vet_fees, "613651", "Honoraires des vétérinaires", "61365", "Honoraires"],
    ["insurance, kind not given (FQ24)", EXPENSE_ACCOUNTS.insurance, "61348", "Autres assurances", "61348", "Autres assurances"],
    ["insurance, multirisk (FQ24)", EXPENSE_ACCOUNTS.insurance_multirisk, "61341", "Assurances multirisques (vol, incendie, responsabilité civile...)", "61341", "Assurances multirisques (vol, incendie, responsabilité civile...)"],
    ["insurance, operating risks (FQ24)", EXPENSE_ACCOUNTS.insurance_operating, "61343", "Assurances – risques d’exploitation", "61343", "Assurances – risques d’exploitation"],
    ["insurance, transport equipment (FQ24)", EXPENSE_ACCOUNTS.insurance_transport, "61345", "Assurances – matériel de transport", "61345", "Assurances – matériel de transport"],
    ["packaging lost, purchase (FQ26)", POSTED_ACCOUNTS.find((o) => o.op === "packagingLost")!.account, "61231", "Achats d’emballages perdus", "61231", "Achats d’emballages perdus"],
    ["packaging recoverable, purchase (FQ26)", POSTED_ACCOUNTS.find((o) => o.op === "packagingReturnable")!.account, "61232", "Achats d’emballages récupérables non identifiables", "61232", "Achats d’emballages récupérables non identifiables"],
    ["packaging lost, stock (FQ26)", STOCK_ACCOUNTS.packaging_lost.stock, "31231", "Emballages perdus", "31231", "Emballages perdus"],
    ["packaging recoverable, stock (FQ26)", STOCK_ACCOUNTS.packaging_returnable.stock, "31232", "Emballages récupérables non identifiables", "31232", "Emballages récupérables non identifiables"],
    ["packaging, variation (FQ26)", STOCK_ACCOUNTS.packaging_lost.variation, "61243", "Variation des stocks d’emballage", "61243", "Variation des stocks d’emballage"],
    ["vaccine, purchase (FQ29)", POSTED_ACCOUNTS.find((o) => o.op === "vetProducts")!.account, "612123", "Produits vétérinaires et autres produits de défense des animaux", "6121", "Achats de matières premières"],
    ["vaccine, stock (FQ29)", STOCK_ACCOUNTS.vaccine.stock, "3121", "Matières premières", "3121", "Matières premières"],
    ["vaccine, variation (FQ29)", STOCK_ACCOUNTS.vaccine.variation, "612412", "Variation des stocks de matières premières Agricoles – Animaux", "61241", "Variation des stocks de Matières Premières"],
  ])("T128: %s posts on %s, then %s (%s) with the PCA, %s (%s) without", (_, rule, pca, pcaLabel, cgnc, cgncLabel) => {
    const leaf = (chart: typeof withPca, n: string) => chart.has(n) && ![...chart.values()].some((a) => a.parent === n);
    expect(postingAccount(rule, everything, withPca)).toBe(pca);
    expect(withPca.get(pca)?.label).toBe(pcaLabel);
    expect(leaf(withPca, pca)).toBe(true);
    expect(postingAccount(rule, everything, cgncOnly)).toBe(cgnc);
    expect(cgncOnly.get(cgnc)?.label).toBe(cgncLabel);
    expect(leaf(cgncOnly, cgnc)).toBe(true);
  });

  // T128, FQ24: the platform asks no entity whether it takes part in an aggregation project (law 04-12), so no rule posts
  // on an Agrégés / Agrégateur sub-account (712128 included: seeded, used by no rule), and those of 3421, 3424 and 4411
  // are not seeded. 31233 and 61233 (FQ26: « usage mixte », not defined) are seeded, used by no rule.
  it("posts nothing on an Agrégés / Agrégateur sub-account, nor on 31233 or 61233", () => {
    const rules = new Set([...POSTED_ACCOUNTS.map((o) => o.account), ...Object.values(EXPENSE_ACCOUNTS), ...Object.values(STOCK_ACCOUNTS).flatMap((a) => [a.stock, a.variation])]);
    const aggregation = seed.accounts.filter((a) => /agr[ée]g/i.test(a.label)).map((a) => a.number);
    expect(aggregation).toContain("712128");
    for (const n of [...aggregation, "31233", "61233"]) expect(rules.has(n), n).toBe(false);
    for (const n of ["34217", "34218", "44117", "44118"]) expect(withPca.has(n), n).toBe(false);
  });
});
