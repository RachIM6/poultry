type T = (key: string, values?: Record<string, string>) => string;
type Grade = { label: string; minGrams: number | null; maxGrams: number | null };

/** SPEC-m3 R8: a grade's label with its weight limits once known ("M · 53–63 g"), the label alone until then. */
export function gradeLabel(t: T, g: Grade) {
  const [min, max] = [g.minGrams, g.maxGrams].map((n) => (n === null ? null : String(n))); // String: Latin digits in Arabic too
  const limits =
    min !== null && max !== null ? t("EggStock.limits", { min, max }) : min !== null ? t("EggStock.limitsMin", { min }) : max !== null ? t("EggStock.limitsMax", { max }) : null;
  return limits ? `${g.label} · ${limits}` : g.label;
}

/** R8: the "limits to confirm" note, while a grade has neither limit. */
export const limitsPending = (grades: readonly Grade[]) => grades.some((g) => g.minGrams === null && g.maxGrams === null);
