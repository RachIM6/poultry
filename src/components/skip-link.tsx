"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

// WCAG 2.4.1 and 2.4.3 for the signed-in screens: the app layout's `#main` holds the page. Earlier pages stay in the DOM,
// hidden, after a client navigation (cacheComponents), so "the page's h1" is the one that is visible.
const title = () => [...document.querySelectorAll<HTMLElement>("#main h1")].find((h) => h.getClientRects().length > 0);

/**
 * « Aller au contenu », the first stop of the keyboard, shown when it has the focus: past the header's controls. Not a
 * hash change (/batches reads its hash), a focus. Then, on each client navigation, the focus goes to the new page's
 * title, which Next's route announcer only reads out: the keyboard starts from the page, not from the link left behind.
 * None on the first load, and no scroll.
 */
export function SkipLink() {
  const t = useTranslations("Header");
  const pathname = usePathname();
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    const now = document.activeElement;
    if (now && now !== document.body && document.getElementById("main")?.contains(now) && now.getClientRects().length > 0) return; // the page's own autoFocus
    const h1 = title();
    if (h1 && !h1.hasAttribute("tabindex")) h1.tabIndex = -1;
    (h1 ?? document.getElementById("main"))?.focus({ preventScroll: true }); // a page still loading: its column
  }, [pathname]);
  return (
    <a
      href="#main"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById("main")?.focus();
      }}
      className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-2 focus:z-30 focus:rounded-xl focus:bg-chick focus:px-4 focus:py-2.5 focus:font-semibold focus:text-ink print:hidden"
    >
      {t("skip")}
    </a>
  );
}
