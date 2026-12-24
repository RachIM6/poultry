"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useTranslations } from "next-intl";
import { useEffect, type ReactNode } from "react";
import { FirstPull } from "@/components/first-pull";
import { Link } from "@/i18n/navigation";
import { currentScope, scopeKey, type Scope } from "@/offline/db";
import { startSync } from "@/offline/sync";

/**
 * Static offline shells (SPEC-m4 §7): who is signed in on this phone, remembered by the last online visit, like /batches.
 * Renders nothing while reading the phone's storage, a login link when nobody is, and syncs while open. Before the
 * scope's first pull, says the data is coming (FirstPull); `needsData={false}` for a screen that reads only the scope.
 */
export function Scoped({ needsData = true, children }: { needsData?: boolean; children: (scope: Scope) => ReactNode }) {
  const t = useTranslations("Sync");
  const scope = useLiveQuery(() => currentScope().then((s) => s ?? null), [], undefined);
  if (scope === undefined) return null;
  if (scope === null) {
    return (
      <p>
        {t("signedOut")} <Link href="/login" className="underline underline-offset-4">{t("login")}</Link>
      </p>
    );
  }
  const screen = <Syncing key={scopeKey(scope)} scope={scope}>{children(scope)}</Syncing>;
  return needsData ? <FirstPull key={scopeKey(scope)} scope={scope}>{screen}</FirstPull> : screen;
}

function Syncing({ scope, children }: { scope: Scope; children: ReactNode }) {
  const { userId, organizationId, role } = scope;
  useEffect(() => startSync({ userId, organizationId, role }), [userId, organizationId, role]);
  return children;
}
