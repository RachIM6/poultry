"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useTranslations } from "next-intl";
import { useEffect, type ReactNode } from "react";
import { localDb, metaValue, type Scope } from "@/offline/db";
import { startSync } from "@/offline/sync";

/**
 * Mobile review: right after sign-in on a new phone, the screens read an empty local store and said « Aucune bande »
 * until the first pull ended. Until this scope's first complete sync (`lastSyncAt`; logout and a new role clear it), a
 * screen says its data is loading, or that it comes once the phone is connected; then it renders. The page lists
 * "Sync.firstPull" and "Sync.firstPullOffline". `main`: the note in a page column, for a screen without a Page around it.
 */
export function FirstPull({ scope, main = false, children }: { scope: Scope; main?: boolean; children: ReactNode }) {
  const t = useTranslations("Sync");
  const { userId, organizationId, role } = scope;
  const state = useLiveQuery(async () => {
    const db = localDb({ userId, organizationId });
    if (await metaValue(db, "lastSyncAt")) return "done";
    const outcome = await metaValue(db, "lastOutcome");
    return outcome && outcome !== "ok" ? "offline" : "loading";
  }, [userId, organizationId]);
  const waiting = state === "loading" || state === "offline";
  // The screen starts the sync once it renders; until then, this does (one shared loop per scope, src/offline/sync.ts).
  useEffect(() => (waiting ? startSync({ userId, organizationId, role }) : undefined), [waiting, userId, organizationId, role]);
  if (state === "done") return children;
  if (!waiting) return null; // reading the phone's storage
  const note = <p role="status">{state === "loading" ? t("firstPull") : t("firstPullOffline")}</p>;
  return main ? <main className="mx-auto w-full max-w-xl flex-1 p-5">{note}</main> : note;
}
