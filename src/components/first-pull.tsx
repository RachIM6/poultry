"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { localDb, metaValue, type Scope } from "@/offline/db";
import { startSync } from "@/offline/sync";

// A first pull still running after this long is treated as stuck: the screen comes back under the note. The service
// worker gives up on a dead link after 5 s (src/sw.ts), but a first visit has no worker yet.
const STUCK_MS = 10_000;

/**
 * Mobile review: right after sign-in on a new phone, the screens read an empty local store and said « Aucune bande »
 * until the first pull ended. Until this scope's first complete sync (`lastSyncAt`; logout and a new role clear it):
 * while that pull runs online, a screen says its data is loading instead of showing itself; once a round failed (no
 * network, a stuck link), the note says the data comes once connected and the screen shows under it, so its forms still
 * record offline. The page lists "Sync.firstPull" and "Sync.firstPullOffline". `main`: the note in a page column, for a
 * screen without a Page around it.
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
  const [stuck, setStuck] = useState(false);
  const waiting = state === "loading" || state === "offline";
  // The screen starts the sync once it renders; until then, this does (one shared loop per scope, src/offline/sync.ts).
  useEffect(() => (waiting ? startSync({ userId, organizationId, role }) : undefined), [waiting, userId, organizationId, role]);
  useEffect(() => {
    if (state !== "loading") return;
    const timer = setTimeout(() => setStuck(true), STUCK_MS);
    return () => clearTimeout(timer);
  }, [state]);
  if (state === undefined) return null; // reading the phone's storage
  const loading = state === "loading" && navigator.onLine;
  const blocking = loading && !stuck;
  let note: ReactNode = waiting && <p role="status">{loading ? t("firstPull") : t("firstPullOffline")}</p>;
  if (note && main) note = blocking ? <main className="mx-auto w-full max-w-xl flex-1 p-5">{note}</main> : <div className="mx-auto w-full max-w-xl px-5 pt-5">{note}</div>;
  // The same two slots whatever the state: when the note goes, the screen under it stays mounted (its open sheet, a
  // file being sent) instead of starting again.
  return (
    <>
      {note}
      {blocking ? null : children}
    </>
  );
}
