"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { postJson } from "@/lib/api";
import { danger, secondary } from "@/components/ui";

/** `everywhere`: also logs out every other phone of this user (a lost phone, T25 S2). `className`: the header menu's items. */
export function LogoutButton({ everywhere = false, className = secondary }: { everywhere?: boolean; className?: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={async () => {
          setFailed(false);
          if (everywhere && !confirm(t("Account.everywhereConfirm"))) return;
          const { currentScope, localDb, signOutLocally } = await import("@/offline/db"); // Dexie stays off the onboarding page's first load
          // poultry-auth §3: unsent changes are kept, but the user must know before leaving.
          const scope = await currentScope();
          if (scope && (await localDb(scope).outbox.count()) > 0 && !confirm(t("Account.unsyncedConfirm"))) return;
          // A shared phone must stop receiving this user's pushes: the server forgets this endpoint, and the phone unsubscribes.
          const push = await navigator.serviceWorker
            ?.getRegistration()
            .then((reg) => reg?.pushManager?.getSubscription())
            .catch(() => null); // never blocks logging out
          // Offline (or refused), the server session stays: wiping the phone and leaving would only look signed out.
          if ((await postJson(everywhere ? "/api/auth/logout?everywhere" : "/api/auth/logout", { endpoint: push?.endpoint })).status !== 200) return setFailed(true);
          if (scope) await signOutLocally(scope);
          try {
            sessionStorage.clear(); // the daily entry's unsaved drafts (daily-entry.tsx): not for the next user of the phone
          } catch {}
          await push?.unsubscribe().catch(() => {});
          // A full load, not a client navigation: Next's router cache would keep this user's pages for the back button.
          window.location.replace(`/${locale}/login`);
        }}
        className={className}
      >
        {t(everywhere ? "Account.logoutEverywhere" : "Account.logout")}
      </button>
      {failed && <p role="alert" className={danger}>{t("errors.NETWORK")}</p>}
    </>
  );
}
