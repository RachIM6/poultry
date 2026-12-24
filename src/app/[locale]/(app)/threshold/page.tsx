import { headers } from "next/headers";
import { locale } from "next/root-params";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { redirect } from "@/i18n/navigation";
import { formatDay, formatMoney } from "@/lib/format";
import type { FarmDay } from "@/lib/kernel/farm-day";
import { COOPERATIVE_RULE, thresholdTracker } from "@/modules/finance";
import { getTenantContext } from "@/modules/identity";
import { sectionTitle, splitAside, splitNarrow } from "@/components/layout";
import { Page } from "@/components/page";
import { ResultsTabs } from "../results/results-tabs";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Results.section");

// SPEC-finance FN17: this fiscal year's agricultural sales against the exemption threshold, and its status from the
// realised ones (FQ5's three-year rule). Online, owner, manager and accountant. A cooperative gets its own rule's text.
// The section's title and tabs are static; the tracker streams in under them, its threshold as its first heading.
export default function ThresholdPage() {
  const t = useTranslations("Results");
  return (
    <Page width="wide" back="/more" title={t("section")} nav={<ResultsTabs current="threshold" />}>
      <Suspense>
        <Tracker />
      </Suspense>
    </Page>
  );
}

async function Tracker() {
  const [ctx, lang, t] = await Promise.all([getTenantContext(await headers()), locale(), getTranslations()]);
  if (!ctx.ok) return redirect({ href: ctx.error === "NO_MEMBERSHIP" ? "/onboarding" : "/login", locale: lang });
  const tracker = await thresholdTracker(ctx.value);
  if (!tracker.ok && tracker.error === "COOPERATIVE") return <p className="text-sm text-ink-2">{lang === "ar" ? COOPERATIVE_RULE.ruleAr : COOPERATIVE_RULE.ruleFr}</p>;
  if (!tracker.ok || !tracker.value) return <p>{t(tracker.ok ? "Threshold.none" : "Threshold.forbidden")}</p>;
  const { threshold, fiscalYear, bookedCentimes, plannedCentimes, plannedInFull, usage, status, history } = tracker.value;
  const day = (d: string) => formatDay(d as FarmDay, lang);
  const width = `${Math.min(100, Number(usage.percent))}%`;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className={sectionTitle}>{t("Threshold.title", { amount: formatMoney(threshold.centimes) })}</h2>
        <p className="text-sm text-ink-2">{lang === "ar" ? threshold.ruleAr : threshold.ruleFr}</p>
      </div>
      {/* FQ32: « dépassement » only on realised sales; with the planned ones, « dépassement prévu » */}
      {usage.alert && (
        <p role="alert" className="rounded-2xl bg-alert-soft p-3 font-semibold text-alert-fg">
          {t(status.over ? "Threshold.over" : usage.over ? "Threshold.overPlanned" : "Threshold.alert", { percent: String(usage.percent) })}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <p className="font-semibold">{status.exempt ? t("Threshold.exempt") : t(status.over ? "Threshold.taxableOver" : "Threshold.taxableWaiting", { day: day(status.exemptFrom) })}</p>
        {status.assumed && <p className="text-sm text-ink-2">{t("Threshold.assumed")}</p>}
      </div>
      {/* Wide screens: this year, and the last three beside it. */}
      <div className={splitNarrow}>
        <section className="flex flex-col gap-2" aria-labelledby="threshold-year">
          <h2 id="threshold-year" className={sectionTitle}>{t("Threshold.year", { from: day(fiscalYear.from), to: day(fiscalYear.to) })}</h2>
          {/* aria-valuenow stays within its max; the text says the real share, over 100 % too */}
          <div className="h-3 w-full rounded-full bg-line" role="progressbar" aria-labelledby="threshold-year" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Number(usage.percent))} aria-valuetext={`${String(usage.percent)} %`}>
            <div className={`h-3 rounded-full ${usage.alert ? "bg-alert" : "bg-olive"}`} style={{ width }} />
          </div>
          <dl className="grid grid-cols-2 gap-2">
            <dt>{t("Threshold.booked")}</dt>
            <dd className="text-end tabular-nums"><bdi dir="ltr">{formatMoney(bookedCentimes)}</bdi></dd>
            <dt>{t("Threshold.planned")}</dt>
            <dd className="text-end tabular-nums"><bdi dir="ltr">{formatMoney(plannedCentimes)}</bdi></dd>
            <dt className="font-semibold">{t("Threshold.total")}</dt>
            <dd className="text-end font-semibold tabular-nums"><bdi dir="ltr">{formatMoney(usage.totalCentimes)} · {String(usage.percent)} %</bdi></dd>
          </dl>
          {plannedInFull && <p className="text-sm text-ink-2">{t("Threshold.plannedInFull")}</p>}
        </section>
        <section className={`flex flex-col gap-2 ${splitAside}`}>
          <h2 className={sectionTitle}>{t("Threshold.history")}</h2>
          <ul className="flex flex-col gap-1" aria-label={t("Threshold.history")}>
            {history.map((h) => (
              <li key={h.from} className="flex justify-between gap-4">
                <span>{day(h.from)} – {day(h.to)}</span>
                <span className={`tabular-nums ${h.over ? "font-semibold text-alert" : ""}`}>
                  <bdi dir="ltr">{formatMoney(h.bookedCentimes)}</bdi>{h.over ? ` · ${t("Threshold.overShort")}` : ""}{h.complete ? "" : ` · ${t("Threshold.partial")}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
