// SPEC-finance FN17, §7. Pure. The threshold and its rule are configuration with a validity date (FQ5): a change of
// law adds an entry, it never edits a past one.

export type Threshold = { validFrom: string; centimes: bigint; ruleFr: string; ruleAr: string; source: string };

// FQ5, answered in the accountant's opinion of 2026-12-16 (SPEC-finance §9): the threshold applies to every farm since
// 1 January 2020, the end of the transition the 2014 finance law set.
export const THRESHOLDS: readonly Threshold[] = [
  {
    validFrom: "2020-01-01",
    centimes: 500_000_000n, // 5 000 000,00 DH of agricultural revenue
    ruleFr:
      "Le revenu agricole est exonéré lorsque le chiffre d’affaires agricole annuel réalisé est inférieur à 5 000 000 DH (CGI art. 47-I pour l’IR ; art. 6-I-A-29° pour l’IS) ; à 5 000 000 DH exactement, il ne l’est pas. Une exploitation devenue imposable ne redevient exonérée qu’après trois exercices consécutifs sous ce seuil : ces trois exercices restent imposables, et l’exonération s’applique à partir du quatrième si son chiffre d’affaires est lui aussi sous le seuil (note circulaire DGI n° 722).",
    ruleAr:
      "يُعفى الدخل الفلاحي إذا كان رقم المعاملات الفلاحي السنوي المحقق أقل من 5.000.000 درهم (المدونة العامة للضرائب، المادة 47-I بالنسبة للضريبة على الدخل، والمادة 6-I-A-29° بالنسبة للضريبة على الشركات)؛ ولا يُعفى إذا بلغ 5.000.000 درهم بالضبط. والاستغلالية التي أصبحت خاضعة للضريبة لا تستعيد الإعفاء إلا بعد ثلاث سنوات مالية متتالية دون هذا السقف: تبقى هذه السنوات الثلاث خاضعة للضريبة، ويُطبَّق الإعفاء ابتداءً من السنة الرابعة إذا كان رقم معاملاتها أيضًا دون السقف (المذكرة الدورية للمديرية العامة للضرائب رقم 722).",
    source: "CGI art. 47-I, art. 6-I-A-29°; DGI note circulaire n° 722; finance law 2014 (every farm from 2020-01-01); the accountant's opinion of 2026-12-16 (SPEC-finance §9 FQ5)",
  },
];

/** FQ5: a cooperative is outside the 5 M DH threshold (CGI art. 7-I); its own 10 M DH tracker is deferred (§9). */
export const COOPERATIVE_RULE = {
  ruleFr:
    "Une coopérative ne relève pas du seuil de 5 000 000 DH (CGI art. 7-I) : celle qui se limite à collecter et à commercialiser les produits de ses membres est exonérée sans seuil ; celle qui les transforme est exonérée tant que son chiffre d’affaires annuel hors TVA est inférieur à 10 000 000 DH. Le suivi de ce seuil n’est pas encore disponible.",
  ruleAr:
    "لا تخضع التعاونية لسقف 5.000.000 درهم (المدونة العامة للضرائب، المادة 7-I): التعاونية التي يقتصر نشاطها على جمع منتجات أعضائها وتسويقها معفاة دون سقف؛ والتي تقوم بتحويلها معفاة ما دام رقم معاملاتها السنوي دون احتساب الضريبة على القيمة المضافة أقل من 10.000.000 درهم. تتبع هذا السقف غير متاح بعد.",
};

/** The threshold in force on `day` (the latest one valid from it), or null before the first. */
export function thresholdOn(day: string, list: readonly Threshold[] = THRESHOLDS): Threshold | null {
  return [...list].filter((t) => t.validFrom <= day).sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0] ?? null;
}

export const ALERT_PERCENT = 90n;

/** §7: (booked + planned) ÷ threshold, in whole percent rounded down; the alert from 90 %. */
export function thresholdUsage(bookedCentimes: bigint, plannedCentimes: bigint, thresholdCentimes: bigint) {
  const total = bookedCentimes + plannedCentimes;
  const percent = (total * 100n) / thresholdCentimes;
  return { totalCentimes: total, percent, alert: percent >= ALERT_PERCENT, over: total >= thresholdCentimes };
}

/** A fiscal year's realised agricultural sales; `complete`: the books cover the whole year. */
export type YearSales = { centimes: bigint; complete: boolean };

/**
 * FQ5 (the accountant's opinion of 2026-12-16): a fiscal year's tax status from realised sales only. A year at or over
 * the threshold is taxable; one under it is exempt unless one of the three years before was over (DGI note n° 722:
 * after a year over, three years under stay taxable, the fourth under is exempt). `previous`: newest first, only the
 * last three count; a year the books don't fully cover counts as what they hold, so as under unless that already
 * reaches the threshold, and `assumed` says the answer rests on one. `waitYears`: how many fiscal years after this one
 * the exemption comes back at the earliest (0: exempt now).
 */
export function exemptionStatus(yearCentimes: bigint, previous: readonly YearSales[], thresholdCentimes: bigint) {
  const over = yearCentimes >= thresholdCentimes;
  const last3 = previous.slice(0, 3);
  const lastOver = last3.findIndex((y) => y.centimes >= thresholdCentimes);
  const waitYears = over ? 4 : lastOver === -1 ? 0 : 3 - lastOver;
  const read = over ? [] : last3.slice(0, lastOver === -1 ? 3 : lastOver); // the years the answer rests on being under
  return { over, exempt: waitYears === 0, waitYears, assumed: read.some((y) => !y.complete) || (!over && lastOver === -1 && last3.length < 3) };
}
