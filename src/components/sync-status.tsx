"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { isInstalled } from "@/components/install-prompt";
import { Link } from "@/i18n/navigation";
import { formatDateTime, formatDay } from "@/lib/format";
import type { FarmDay } from "@/lib/kernel/farm-day";
import type { Role } from "@/lib/tenant";
import { currentScope, localDb, metaValue, rememberScope, scopeKey, type RejectedEntry, type Scope } from "@/offline/db";
import { payloadSummary, redoHref, refusalContext } from "@/offline/refused";
import { requestSync, startSync } from "@/offline/sync";
import { cell, row, rowHead, rowTable, sectionTitle } from "@/components/layout";
import { card, secondarySm } from "@/components/ui";

/**
 * On the home (online, and its offline twin /today): remembers who is signed in on this phone for the offline pages and
 * the service worker, and keeps the sync loop running. What waits to be sent is the header's chip (app-header-live.tsx).
 */
export function SyncStart({ userId, organizationId, role }: { userId: string; organizationId: string; role: Role }) {
  useEffect(() => {
    const scope = { userId, organizationId, role };
    // After rememberScope: a role change clears local records first, so no pull lands before the clear (T25 S5).
    let stop: (() => void) | undefined;
    let ended = false;
    void rememberScope(scope).then(() => {
      if (!ended) stop = startSync(scope);
    });
    return () => {
      ended = true;
      stop?.();
    };
  }, [userId, organizationId, role]);
  return null;
}

/** The /sync shell: works offline from IndexedDB alone (poultry-pwa §0.12). */
export function SyncPanel() {
  const t = useTranslations("Sync");
  const scope = useLiveQuery(() => currentScope().then((s) => s ?? null), [], undefined);
  if (scope === undefined) return null; // reading the phone's storage
  if (scope === null) {
    return (
      <p>
        {t("signedOut")}{" "}
        <Link href="/login" className="underline underline-offset-4">{t("login")}</Link>
      </p>
    );
  }
  return <ScopedPanel key={scopeKey(scope)} {...scope} />;
}

/**
 * poultry-pwa §0.8: whether the browser keeps this phone's data. persisted() only reads the answer PwaProvider asked for:
 * a status line never prompts (Firefox's persist() can). Not kept and not installed, the advice is to install: Safari
 * wipes a site's storage after 7 days unused.
 */
function Kept() {
  const t = useTranslations();
  const [kept, setKept] = useState<boolean>();
  useEffect(() => void navigator.storage?.persisted?.().then(setKept, () => setKept(false)), []);
  if (kept === undefined) return null;
  if (kept) return <p className="text-sm text-ink-2">{t("Sync.kept")}</p>;
  if (isInstalled()) return <p className="text-sm text-ink-2">{t("Sync.notKept")}</p>;
  return (
    <p className="text-sm text-ink-2">
      {t("Sync.notKeptInstall")} <Link href="/install" className="underline underline-offset-4">{t("Install.title")}</Link>
    </p>
  );
}

function ScopedPanel({ userId, organizationId, role }: Scope) {
  const t = useTranslations();
  const locale = useLocale();
  useEffect(() => startSync({ userId, organizationId, role }), [userId, organizationId, role]);

  const state = useLiveQuery(async () => {
    const db = localDb({ userId, organizationId });
    const [pending, rejected, lastSyncAt, outcome] = await Promise.all([
      db.outbox.count(),
      db.needsAttention.toArray(),
      metaValue(db, "lastSyncAt"),
      metaValue(db, "lastOutcome"),
    ]);
    // The names that say where each refused write belongs and who or what it was about.
    const places = rejected.length > 0 ? await db.records.where("entity").anyOf("batch", "house", "farm", "buyer", "stockItem", "supplier").toArray() : [];
    return { pending, rejected, lastSyncAt, outcome, places };
  }, [userId, organizationId]);

  if (!state) return null;
  const { pending, rejected, lastSyncAt, outcome, places } = state;
  // V6: the server sends the raw laying days to discard first; the phone formats them. Older entries have no values.
  const message = ({ messageKey, messageValues: v }: RejectedEntry) =>
    messageKey === "errors.EGGS_IN_WITHDRAWAL" && typeof v?.days === "string"
      ? t("EggSale.discardFirst", { days: v.days.split(",").map((d) => formatDay(d as FarmDay, locale)).join(", ") })
      : t(messageKey, v);
  const label = (type: string) => (t.has(`Sync.types.${type}`) ? t(`Sync.types.${type}`) : t("Sync.unknownType"));
  const dismiss = (entry: RejectedEntry) => confirm(t("Sync.dismissConfirm")) && localDb({ userId, organizationId }).needsAttention.delete(entry.id);

  // tasks/plan-ui-cleanup.md §4: the status card holds « Synchroniser maintenant » (a small button: the sync runs on its
  // own); the refused writes read as a table from lg, one card each on the phone.
  return (
    <>
      <div role="status" className={`${card} lg:max-w-xl`}>
        <p className="text-sm text-ink-2">{t("Sync.savedHere")}</p>
        <Kept />
        <p className="text-lg font-semibold">{pending > 0 ? t("Sync.pending", { count: String(pending) }) : t("Sync.upToDate")}</p>
        <p className="text-sm text-muted">{lastSyncAt ? t("Sync.lastSync", { time: formatDateTime(lastSyncAt, locale) }) : t("Sync.never")}</p>
        {outcome === "offline" && <p>{t("Sync.offline")}</p>}
        {outcome === "wrong-scope" && <p>{t("Sync.wrongScope")}</p>}
        {outcome === "unauthenticated" && (
          <p>
            {t("Sync.unauthenticated")}{" "}
            <Link href="/login" className="underline underline-offset-4">{t("Sync.login")}</Link>
          </p>
        )}
        <button type="button" onClick={requestSync} className={`${secondarySm} mt-1`}>
          {t("Sync.syncNow")}
        </button>
      </div>
      {rejected.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className={sectionTitle}>{t("Sync.attention")}</h2>
          <p className="text-sm text-ink-2">{t("Sync.attentionHint")}</p>
          <ul className={`${rowTable} lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto_auto]`}>
            <li aria-hidden="true" className={rowHead}>
              <span>{t("Sync.colWhat")}</span>
              <span>{t("Sync.colWhy")}</span>
              <span>{t("Sync.colWhen")}</span>
            </li>
            {rejected.map((entry) => {
              const { place, day } = refusalContext(entry.payload, places);
              const values = payloadSummary(entry.payload, places, (key, v) => t(key, v), locale);
              const href = redoHref(entry.type, entry.payload);
              return (
                <li key={entry.id} className={`${row} border-s-4 border-alert-fg lg:border-s-0`}>
                  <div className={cell}>
                    <h3 className="font-semibold">{label(entry.type)}</h3>
                    {(place || day) && <span className="text-sm text-ink-2">{[place, day && formatDay(day as FarmDay, locale)].filter(Boolean).join(" · ")}</span>}
                  </div>
                  <span className={cell}>
                    <span className="text-alert-fg">{message(entry)}</span>
                    {values.length > 0 && (
                      <span className="text-sm">
                        <span className="font-medium">{t("Sync.values")}</span> <span className="break-words">{values.join(" · ")}</span>
                      </span>
                    )}
                  </span>
                  <span className="text-sm whitespace-nowrap text-muted">{formatDateTime(entry.createdAt, locale)}</span>
                  <span className="flex flex-wrap gap-2 lg:justify-end">
                    {href && <Link href={href} className={secondarySm}>{t("Sync.redo")}</Link>}
                    <button type="button" onClick={() => dismiss(entry)} className={secondarySm}>{t("Sync.dismiss")}</button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
