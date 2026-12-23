"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { moreGroups } from "@/components/more-groups";
import { Scoped } from "@/components/scoped";
import { card } from "@/components/ui";
import { Link } from "@/i18n/navigation";
import { rememberSignedIn } from "@/lib/api";

const row = "flex min-h-12 items-center justify-between py-2 after:text-muted after:content-['›'] rtl:after:content-['‹']";

/** The /more page's groups, for the role of whoever is signed in on this phone (SPEC-m5 PA2: « Mes exploitations » too). */
export function MoreLinks() {
  const t = useTranslations();
  // Online, the server's answer: a changed role (or a phone that forgot who signed in) shows the right links, as the
  // server-rendered page did. The links update when it lands.
  useEffect(() => {
    if (navigator.onLine) void rememberSignedIn();
  }, []);
  return (
    <Scoped needsData={false}>
      {(scope) =>
        moreGroups(scope).map((g) => (
          <section key={g.title} aria-label={t(g.title)} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-ink-2">{t(g.title)}</h2>
            <ul className={card}>
              {g.links.map((l) => (
                <li key={l.href} className="border-t border-line first:border-t-0">
                  <Link href={l.href} className={row}>{t(l.label)}</Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      }
    </Scoped>
  );
}
