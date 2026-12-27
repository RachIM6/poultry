"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import { farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import {
  Batch,
  DEATH_CAUSES,
  FLOCK_MUTATIONS as M,
  birdsOnHand,
  birdsStarted,
  changedFields,
  dailyEntryId,
  mergeDay,
  type BatchDto,
  type DailyEntryDto,
  type DayFields,
  type DeathCause,
  type SoldBirdsDto,
} from "@/modules/flock/shared";
import { parseQuantity, type StockItemDto } from "@/modules/inventory/shared";
import { card, danger, field, primary, secondarySm, warn } from "@/components/ui";
import { SaveStatus } from "@/components/save-status";

// SPEC B2 on the phone: one short screen, built to be filled in under a minute. Same checks as the server; only the
// fields that changed are sent, so two phones entering the same day merge instead of overwriting each other.

const today = () => farmDayOf(new Date());

/** The feed of the batch's latest earlier day: a new day starts on it (starter, then grower, then finisher), not on the first item. */
export const lastFeed = (entries: DailyEntryDto[], day: string) =>
  entries.reduce<DailyEntryDto | undefined>((last, e) => (e.feed && e.day < day && (!last || e.day > last.day) ? e : last), undefined)?.feed?.stockItemId;

export type Write = (mutation: { type: string; payload: unknown }, records: { entity: string; id: string; data: unknown }[]) => Promise<boolean>;

/** The form's fields as text, as FormData reads them: a draft, or a saved day's (none: an empty day on `feedItem`). */
export type Fields = Record<string, string>;
const kg = (g: number) => String(g / 1000).replace(".", ",");
export const savedFields = (saved: DayFields | null, feedItem: string, flags?: boolean): Fields => ({
  dead: saved?.dead ? String(saved.dead) : "",
  cause: saved?.deathCause ?? "unknown",
  culled: saved?.culled ? String(saved.culled) : "",
  feedItem: saved?.feed?.stockItemId ?? feedItem,
  feedKg: saved?.feed ? kg(saved.feed.grams) : "",
  water: saved?.waterMl ? kg(saved.waterMl) : "",
  note: saved?.note ?? "",
  ...(flags && { exceptional: saved?.deathExceptional ? "on" : "" }), // the checkbox, only on the form that shows it (T129)
});

/** `now`, the form's fields, when one differs from the saved day's; else null: nothing typed to keep. A field on one
 * side only counts as empty on the other (an unticked checkbox is not in FormData). */
export const unsaved = (now: Fields, saved: Fields) => (Object.keys({ ...now, ...saved }).some((k) => (now[k] ?? "") !== (saved[k] ?? "")) ? now : null);
const fieldsOf = (form: HTMLFormElement): Fields => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]));

/** The day a link asks for (`?day=`, a missing day), if the batch has it; else today. */
export const openDay = (search: string, placedOn: string, now: string) => {
  const day = new URLSearchParams(search).get("day");
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= placedOn && day <= now ? day : now;
};

// Mobile review: typed values outlive Android killing the app (WhatsApp opened, then back). Kept in sessionStorage,
// written when the page hides; the logout clears it (logout-button.tsx). Unavailable storage: no draft, no error.
const readDraft = (key: string): Fields | null => {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") as Fields | null;
  } catch {
    return null;
  }
};
const writeDraft = (key: string, fields: Fields | null) => {
  try {
    if (fields) sessionStorage.setItem(key, JSON.stringify(fields));
    else sessionStorage.removeItem(key);
  } catch {}
};

/** `draftKey`: the scope's and the batch's, so a draft never shows to another user or on another batch. `flags`
 * (SPEC-finance FC4, T129): the owner or the manager may mark the day's dead as an exceptional mortality. */
export function DayForm({ batch, entries, sold, feedItems, write, draftKey, flags }: { batch: BatchDto; entries: DailyEntryDto[]; sold: SoldBirdsDto[]; feedItems: StockItemDto[]; write: Write; draftKey: string; flags?: boolean }) {
  const t = useTranslations();
  // A missing day's link opens that day; the day stays in the URL, so a reload reopens it with its draft.
  const [day, setDay] = useState(() => openDay(typeof window === "undefined" ? "" : window.location.search, batch.placedOn, today()));
  const key = `${draftKey}:${day}`;
  const [draft, setDraft] = useState(() => readDraft(key));
  const [asking, setAsking] = useState<string>(); // another day, asked for while values are typed
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const saved = savedFields(entries.find((e) => e.id === dailyEntryId(batch.id, day)) ?? null, feedItems.find((i) => i.id === lastFeed(entries, day))?.id ?? feedItems[0]?.id ?? "", flags);
  // What the last save sent. The saved day is read back from the phone's store a moment after the save (a live query),
  // so until then the form would look typed and a quick change of date was held by the question (PR #341, kpi.spec).
  const sent = useRef<Fields | null>(null);
  /** The form's fields when they differ from both the saved day and the save under way; else null. */
  const typedFields = (f: HTMLFormElement | null, base: Fields) => {
    const now = f && unsaved(fieldsOf(f), base);
    return now && (sent.current ? unsaved(now, sent.current) : now);
  };
  useEffect(() => {
    const keep = () => writeDraft(key, typedFields(form.current, saved));
    const hidden = () => document.visibilityState === "hidden" && keep();
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hidden);
    };
  });
  const go = (next: string) => {
    writeDraft(key, null); // the day left: what was typed there is dropped (asked first)
    sent.current = null;
    setAsking(undefined);
    setDraft(readDraft(`${draftKey}:${next}`));
    setDay(next);
    const url = new URL(window.location.href);
    url.searchParams.set("day", next);
    window.history.replaceState(null, "", url);
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={id}>{t("Day.day")}</label>
        <input
          id={id}
          type="date"
          value={day}
          max={today()}
          min={batch.placedOn}
          onChange={(e) => {
            const next = e.target.value;
            if (!next || next === day) return;
            if (typedFields(form.current, saved)) setAsking(next);
            else go(next);
          }}
          className={field}
        />
      </div>
      {asking && (
        <div role="alert" className={`${warn} flex flex-wrap items-center gap-2`}>
          <p className="flex-1">{t("Ui.discardAsk")}</p>
          <button type="button" onClick={() => setAsking(undefined)} className={secondarySm}>{t("Ui.keepEditing")}</button>
          <button type="button" onClick={() => go(asking)} className={secondarySm}>{t("Ui.discard")}</button>
        </div>
      )}
      {draft && <p className="rounded-2xl bg-chick-soft p-3 text-sm">{t("Day.draftRestored")}</p>}
      {/* keyed by day: switching days reloads that day's saved values, or its draft */}
      <EntryFields
        key={day}
        form={form}
        initial={draft ?? saved}
        batch={batch}
        day={day}
        entries={entries}
        sold={sold}
        feedItems={feedItems}
        write={write}
        flags={flags}
        onSaving={() => (sent.current = form.current && fieldsOf(form.current))}
        onSaved={(ok) => {
          if (!ok) return void (sent.current = null); // not saved: what was typed is still to keep
          writeDraft(key, null);
          setDraft(null);
        }}
      />
    </div>
  );
}

function EntryFields({
  form,
  initial,
  batch,
  day,
  entries,
  sold,
  feedItems,
  write,
  flags,
  onSaving,
  onSaved,
}: {
  form: RefObject<HTMLFormElement | null>;
  initial: Fields;
  batch: BatchDto;
  day: string;
  entries: DailyEntryDto[];
  sold: SoldBirdsDto[];
  feedItems: StockItemDto[];
  write: Write;
  flags?: boolean;
  onSaving: () => void;
  onSaved: (ok: boolean) => void;
}) {
  const t = useTranslations();
  const entryId = dailyEntryId(batch.id, day);
  const saved = entries.find((e) => e.id === entryId) ?? null;
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<string>(); // said under the button, in view on a phone

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setResult(undefined);
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const count = (k: string) => (get(k) === "" ? 0 : /^\d+$/.test(get(k)) ? Number(get(k)) : NaN);
    const feedItem = feedItems.find((i) => i.id === get("feedItem"));
    const grams = feedItem && get("feedKg") ? parseQuantity(get("feedKg"), "kg") : null;
    const water = get("water") ? parseQuantity(get("water"), "kg") : null; // litres, to the millilitre: same 3 decimals as kg
    if ((feedItem && get("feedKg") && grams === null) || (get("water") && water === null)) return setError("Stock.invalid");

    const next: DayFields = {
      dead: count("dead"),
      deathCause: count("dead") > 0 ? ((get("cause") || "unknown") as DeathCause) : null,
      ...(flags && { deathExceptional: count("dead") > 0 && data.has("exceptional") }), // a worker's phone never sends it
      culled: count("culled"),
      feed: feedItem && grams ? { stockItemId: feedItem.id, grams } : null,
      waterMl: water,
      note: get("note") || null,
    };
    const aggregate = Batch.rehydrate({ ...batch, placedOn: batch.placedOn as FarmDay, chickUnitPriceCentimes: 0n }, batch.status);
    const onHand = birdsOnHand(birdsStarted(batch), entries.filter((x) => x.id !== entryId), sold); // the other days; B5: sold count too
    const checked = aggregate.checkDay(day as FarmDay, next, onHand, today());
    if (!checked.ok) return setError(checked.error === "INVALID_QUANTITY" ? "Stock.invalid" : `errors.${checked.error}`);
    const changes = changedFields(saved, next);
    if (Object.keys(changes).length === 0) return setError("Day.nothing");
    setError(undefined);

    const entry: DailyEntryDto = { ...mergeDay(saved, next), id: entryId, batchId: batch.id, day }; // as the server merges: a worker's save keeps the owner's flag (T129)
    const movement = next.feed
      ? { id: entryId, farmId: batch.farmId, stockItemId: next.feed.stockItemId, kind: "consumption", quantity: -next.feed.grams, day, reason: null, purchaseId: null }
      : null; // S4: the phone's stock shows the consumption at once
    const records: { entity: string; id: string; data: unknown }[] = [{ entity: "dailyEntry", id: entryId, data: entry }];
    if ("feed" in changes) records.push({ entity: "movement", id: entryId, data: movement });
    onSaving();
    const ok = await write({ type: M.recordDay, payload: { batchId: batch.id, day, changes } }, records);
    setResult(ok ? "Farms.saved" : "Farms.saveFailed");
    onSaved(ok);
  };

  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-2.5">
      <section className={card}>
        <Stepper name="dead" label={t("Day.dead")} defaultValue={initial.dead} step={1} big />
        <fieldset className="flex flex-wrap gap-1.5">
          <legend className="sr-only">{t("Day.cause")}</legend>
          {DEATH_CAUSES.map((c) => (
            <label key={c} className="relative inline-flex min-h-11 cursor-pointer items-center rounded-full border border-line bg-card px-3.5 text-[15px] has-checked:border-ink has-checked:bg-ink has-checked:font-semibold has-checked:text-shell">
              <input type="radio" name="cause" value={c} defaultChecked={initial.cause === c} className="absolute inset-0 cursor-pointer appearance-none rounded-full" />
              {t(`Day.causes.${c}`)}
            </label>
          ))}
        </fieldset>
        {flags && (
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name="exceptional" defaultChecked={initial.exceptional === "on"} className="size-5" />
            {t("Day.exceptional")}
          </label>
        )}
        <div className="border-t border-line pt-2.5">
          <Stepper name="culled" label={t("Day.culled")} defaultValue={initial.culled} step={1} />
        </div>
      </section>
      <section className={card}>
        <Select name="feedItem" label={t("Day.feed")} defaultValue={initial.feedItem}>
          <option value="">{t("Day.noFeed")}</option>
          {feedItems.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
        <Stepper name="feedKg" label={t("Day.feedKg")} defaultValue={initial.feedKg} step={25} decimal big />
        <p className="text-[13px] text-muted">{t("Day.feedHint")}</p>
      </section>
      <section className={card}>
        <Stepper name="water" label={t("Day.water")} defaultValue={initial.water} step={100} decimal />
      </section>
      <Field name="note" label={t("Day.note")} defaultValue={initial.note} maxLength={500} />
      {error && <p role="alert" className={danger}>{t(error)}</p>}
      <button type="submit" className={primary}>{t("Day.save")}</button>
      <SaveStatus message={result} />
      <p className="text-center text-[13px] text-muted">{t("Day.offline")}</p>
    </form>
  );
}

// M1-DailyEntry.dc.html: big − / + around a value that can still be typed (1 425 kg is quicker to type than to tap).
function Stepper({ name, label, defaultValue, step, decimal = false, big = false }: { name: string; label: string; defaultValue: string; step: number; decimal?: boolean; big?: boolean }) {
  const t = useTranslations("Day");
  const id = useId();
  const [value, setValue] = useState(defaultValue);
  const bump = (by: number) => {
    const n = Math.max(0, Math.round(((Number(value.replace(",", ".")) || 0) + by) * 1000) / 1000); // display only: parsed exactly on save
    setValue(n === 0 ? "" : String(n).replace(".", ","));
  };
  const button = `grid ${big ? "size-[52px] text-2xl" : "size-11 text-lg"} shrink-0 place-items-center rounded-2xl font-semibold active:scale-95`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label htmlFor={id} className={`flex-1 ${big ? "text-lg font-semibold" : "text-base text-ink-2"}`}>{label}</label>
      {/* The typed value's focus ring goes round the whole control, as on a field: on the input alone it cut through − and + (WCAG 2.4.7). */}
      <div className="inline-flex items-center rounded-2xl border border-muted bg-shell has-[input:focus-visible]:border-ink has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ink">
        <button type="button" aria-label={t("minus", { step: String(step), label })} onClick={() => bump(-step)} className={button}>−</button>
        <input
          id={id}
          name={name}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          inputMode={decimal ? "decimal" : "numeric"}
          pattern={decimal ? undefined : "\\d*"}
          dir="ltr"
          placeholder="0"
          className={`${big ? "w-24 text-[28px]" : "w-20 text-xl"} min-w-0 self-stretch bg-transparent text-center font-semibold placeholder:text-muted focus-visible:outline-none!`}
        />
        <button type="button" aria-label={t("plus", { step: String(step), label })} onClick={() => bump(step)} className={button}>+</button>
      </div>
    </div>
  );
}

function Field({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm text-ink-2">{label}</label>
      <input id={id} className={field} {...input} />
    </div>
  );
}

function Select({ label, name, defaultValue, children }: { label: string; name: string; defaultValue?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} defaultValue={defaultValue} className={field}>{children}</select>
    </div>
  );
}
