"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";
import { v7 as uuidv7 } from "uuid";
import { rowHead, sectionTitle, splitAside } from "@/components/layout";
import { Pager } from "@/components/pager";
import { pageOf, pickTab, TABLE_PAGE } from "@/components/paging";
import { Tabs } from "@/components/tabs";
import { Scoped } from "@/components/scoped";
import { card, field, primary } from "@/components/ui";
import { SaveStatus } from "@/components/save-status";
import { formatDay, formatMoney } from "@/lib/format";
import { farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import { parseCentimes } from "@/lib/kernel/money";
import { can } from "@/lib/permissions";
import { latestByProduct, PRICE_MUTATIONS as P, PRODUCTS, UNIT, type PriceDto, type Product } from "@/modules/market-prices/shared";
import { localDb, type Scope } from "@/offline/db";
import { writeLocal } from "@/offline/outbox";

// SPEC-m5 MP1, MP2 on the static /prices shell, offline: the farm's own price log. Nothing is shared (MP3).

export const PricesScreen = () => <Scoped>{(scope) => <Prices {...scope} />}</Scoped>;

// Wide screens: the prices in a column, the form beside them in view (360 px); the grid places the three blocks, the
// DOM (the phone's order) stays. The history reads as a table, one card of lines on the phone as before.
const columns = "flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-8";
const history = `${card} gap-2 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_auto] lg:gap-0 lg:overflow-hidden lg:p-0`;
const line = "flex items-baseline justify-between gap-3 text-sm lg:col-span-full lg:grid lg:grid-cols-subgrid lg:gap-x-6 lg:border-t lg:border-line lg:px-4 lg:py-2.5";

function Prices(scope: Scope) {
  const t = useTranslations();
  const locale = useLocale();
  const db = localDb(scope);
  const prices = useLiveQuery(() => db.records.where("entity").equals("price").toArray(), [scope.userId, scope.organizationId]);
  const [message, setMessage] = useState<string>();
  const [key, setKey] = useState(0); // a new key empties the form after a save
  const ids = { product: useId(), price: useId(), day: useId(), seenOn: useId() };
  const search = useSearchParams();
  if (!can(scope, "money.read")) return <p>{t("Prices.forbidden")}</p>;
  if (!prices) return null;
  const all = prices.map((r) => r.data as PriceDto);
  const perUnit = (p: { product: Product; priceCentimes: string }) => t(`Prices.per.${UNIT[p.product]}`, { amount: formatMoney(BigInt(p.priceCentimes)) });
  const today = farmDayOf(new Date());
  // The history by product (?tab=, the products noted, « Tous » first), newest first, paged (?page=): §2.5
  const noted = PRODUCTS.filter((p) => all.some((x) => x.product === p));
  const tab = pickTab(["all", ...noted], search.get("tab"));
  const rows = all.filter((p) => tab === "all" || p.product === tab).sort((a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id));
  const page = pageOf(search.get("page") ?? undefined, rows.length, TABLE_PAGE);

  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const centimes = parseCentimes(String(data.get("price") ?? ""));
    if (centimes === null || centimes <= 0n) return setMessage("errors.INVALID_QUANTITY");
    const p: PriceDto = { id: uuidv7(), product: String(data.get("product")) as Product, day: String(data.get("day")), priceCentimes: String(centimes), seenOn: String(data.get("seenOn") ?? "").trim() || null, byUserId: scope.userId };
    try {
      await writeLocal(db, { type: P.recordPrice, payload: p }, { entity: "price", id: p.id, data: p });
      setMessage("Farms.saved");
      setKey((k) => k + 1);
    } catch {
      setMessage("Farms.saveFailed"); // QuotaExceededError: never pretend it was saved
    }
  };

  return (
    <>
      <SaveStatus message={message} />
      <div className={columns}>
        <section aria-label={t("Prices.latest")} className="flex flex-col gap-2 lg:col-start-1">
          <h2 className={sectionTitle}>{t("Prices.latest")}</h2>
          {all.length === 0 ? (
            <p className="text-ink-2">{t("Prices.none")}</p>
          ) : (
            <ul aria-label={t("Prices.latest")} className={`${card} gap-2`}>
              {latestByProduct(all).map(({ product, latest, changeCentimes }) => (
                <li key={product} className="flex items-baseline justify-between gap-3">
                  <span>
                    <b className="font-semibold">{t(`Prices.products.${product}`)}</b>
                    <span className="block text-sm text-ink-2">{[formatDay(latest.day as FarmDay, locale), latest.seenOn].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="text-end">
                    <b className="whitespace-nowrap">{perUnit(latest)}</b>
                    {changeCentimes !== null && changeCentimes !== 0n && (
                      <span className="block whitespace-nowrap text-sm text-ink-2">{t(changeCentimes > 0n ? "Prices.up" : "Prices.down", { amount: formatMoney(changeCentimes < 0n ? -changeCentimes : changeCentimes) })}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {can(scope, "prices.record") && (
          <form key={key} onSubmit={submit} className={`${card} ${splitAside} lg:col-start-2 lg:row-span-2 lg:row-start-1`} aria-label={t("Prices.add")}>
            <label htmlFor={ids.product}>{t("Prices.product")}</label>
            <select id={ids.product} name="product" className={field}>
              {PRODUCTS.map((p) => <option key={p} value={p}>{t(`Prices.products.${p}`)} ({t(`Prices.units.${UNIT[p]}`)})</option>)}
            </select>
            <label htmlFor={ids.price}>{t("Prices.price")}</label>
            <input id={ids.price} name="price" inputMode="decimal" dir="ltr" required className={field} />
            <label htmlFor={ids.day}>{t("Prices.day")}</label>
            <input id={ids.day} name="day" type="date" required max={today} defaultValue={today} className={field} />
            <label htmlFor={ids.seenOn}>{t("Prices.seenOn")}</label>
            <input id={ids.seenOn} name="seenOn" maxLength={200} className={field} />
            <button type="submit" className={primary}>{t("Prices.save")}</button>
          </form>
        )}
        {all.length > 0 && (
          <section aria-label={t("Prices.history")} className="flex flex-col gap-2 lg:col-start-1">
            <h2 className={sectionTitle}>{t("Prices.history")}</h2>
            {noted.length > 1 && (
              <Tabs
                label={t("Prices.filter")}
                current={tab}
                tabs={["all" as const, ...noted].map((key) => ({
                  key,
                  label: key === "all" ? t("Prices.all") : t(`Prices.products.${key}`),
                  count: key === "all" ? all.length : all.filter((x) => x.product === key).length,
                  href: { pathname: "/prices", query: { tab: key } },
                }))}
              />
            )}
            <ul aria-label={t("Prices.history")} className={history}>
              <li aria-hidden="true" className={rowHead}>
                <span>{t("Prices.day")}</span>
                <span>{t("Prices.product")}</span>
                <span>{t("Prices.where")}</span>
                <span className="text-end">{t("Prices.price")}</span>
              </li>
              {rows.slice((page - 1) * TABLE_PAGE, page * TABLE_PAGE).map((p) => (
                <li key={p.id} className={line}>
                  {/* the phone: one line, "day · product · where"; from lg each part in its column */}
                  <span className="lg:contents">
                    <span className="lg:whitespace-nowrap">{formatDay(p.day as FarmDay, locale)}</span>
                    <span className="lg:hidden"> · </span>
                    <span>{t(`Prices.products.${p.product}`)}</span>
                    {p.seenOn && <span className="lg:hidden"> · </span>}
                    <span>{p.seenOn}</span>
                  </span>
                  <span className="whitespace-nowrap text-end">{perUnit(p)}</span>
                </li>
              ))}
            </ul>
            <Pager page={page} size={TABLE_PAGE} total={rows.length} href={(n) => ({ pathname: "/prices", query: { tab, page: n } })} />
          </section>
        )}
      </div>
    </>
  );
}
