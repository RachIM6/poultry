import type { FarmDay } from "@/lib/kernel/farm-day";
import { leafAccounts, type ChartOfAccounts } from "@/modules/finance/domain/chart";
import { fiscalYearOf, type Line } from "@/modules/finance/domain/entry";

/**
 * SPEC-finance FN5 (T127, the accountant's opinion of 2026-12-16): the "exercices antérieurs" account of each poste of
 * classes 6 and 7, as the CGNC prints it (Tome I, `docs/sources/cgnc-tome-I-p250-340.ocr.txt`; CGNC t. II p. 220 for
 * charges, pp. 247–248 for 7128). A line's poste is its account's first three digits, so a PCA or analytic sub-account
 * (612122, 712121) finds it too; a four-digit key wins over its poste. Several accounts: the first one that is a
 * posting account of the entity's chart (the PCA's 7164, else the CGNC's 7168). An empty list, or no key: the line
 * keeps its own account.
 */
export const PRIOR_YEAR: Readonly<Record<string, readonly string[]>> = {
  "611": ["6118"],
  "612": ["6128"],
  "613": ["6148"], // the CGNC heads 613 and 614 as one poste, "613/614. AUTRES CHARGES EXTERNES" (OCR line 1684)
  "614": ["6148"],
  "616": ["6168"],
  "617": ["6178"],
  "618": ["6188"],
  "6191": ["61981"], // 6198 is subdivided: amortissements (6191–6193) on 61981, provisions (6194–6196) on 61984
  "6192": ["61981"],
  "6193": ["61981"],
  "6194": ["61984"],
  "6195": ["61984"],
  "6196": ["61984"],
  "631": ["6318"],
  "633": ["6338"],
  "638": ["6388"],
  "639": ["6398"],
  "651": ["6518"],
  "656": ["6568"],
  "658": ["6588"],
  "659": ["6598"],
  "711": ["7118"],
  "712": ["7128"],
  "714": ["7148"],
  "716": ["7164", "7168"],
  "718": ["7188"],
  "7191": ["71981"], // as 619: 7198 is subdivided
  "7192": ["71981"],
  "7193": ["71981"],
  "7194": ["71984"],
  "7195": ["71984"],
  "7196": ["71984"],
  "732": ["7328"],
  "733": ["7338"],
  "738": ["7388"],
  "739": ["7398"],
  "751": ["7518"],
  "756": ["7568"],
  "757": ["7578"],
  "758": ["7588"],
  "759": ["7598"],
  // Kept on their own account (SPEC-finance §9 "Prior-year accounts (T127)"): variations of stock; rabais, remises et
  // ristournes (the CGNC's 61298 / 71298 sub-accounts of 6129 / 7129 aren't seeded); the PCA's home consumption (7148
  // is for fixed assets produced); transfers of charges, which no "exercices antérieurs" account names.
  "6114": [],
  "6119": [],
  "6124": [],
  "6129": [],
  "6149": [],
  "7119": [],
  "7129": [],
  "7140": [],
  "7197": [],
  "7397": [],
  "7597": [],
};

const TARGETS = new Set(Object.values(PRIOR_YEAR).flat());

/** The "exercices antérieurs" account of a line's account, among `leaves` (the entity's posting accounts), or the account itself. */
export function priorYearAccount(account: string, leaves: ReadonlySet<string>): string {
  if (TARGETS.has(account)) return account; // already one: a reversal mirrors it
  const key = [account.slice(0, 4), account.slice(0, 3)].find((k) => k in PRIOR_YEAR);
  return (key && PRIOR_YEAR[key].find((a) => leaves.has(a))) || account;
}

/** FN5 (T127): the lines of a record of a closed fiscal year posted in a later one: classes 6–7 on their poste's "exercices antérieurs" account; amounts, sides and the other lines unchanged. */
export function priorYearLines(lines: readonly Line[], chart: ChartOfAccounts): Line[] {
  const leaves = new Set(leafAccounts(chart).map((a) => a.number));
  return lines.map((l) => ({ ...l, account: priorYearAccount(l.account, leaves) }));
}

/** FN5: the last day of `ownDay`'s fiscal year when the posting `day` lies after it (the posting was moved out of that year), else null. */
export function ownYearEndBefore(ownDay: FarmDay, day: FarmDay, startMonth: number): FarmDay | null {
  const { to } = fiscalYearOf(ownDay, startMonth);
  return day > to ? to : null;
}
