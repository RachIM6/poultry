"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { Link } from "@/i18n/navigation";

// tasks/plan-ui-cleanup.md §2.4: tabs are links, not a role="tablist": back and forward work, a tab can be linked and
// opened in a new tab, no JS needed (the /disposal decision: not a half tablist). A client component only for T148's
// effect below; server pages render it as before.
// The current tab comes from `pickTab` (paging.ts, pure, so the unit tests and the phone's lists use it without Next).

type Href = ComponentProps<typeof Link>["href"];

/**
 * Query tabs (`?tab=<key>` on one page; the URL keeps the page's other query) or route tabs (sibling routes of one
 * section, carrying their shared query). It scrolls sideways on the phone instead of wrapping.
 * ```tsx
 * const tab = pickTab(["open", "closed"], search.tab); // paging.ts
 * <Tabs label="Bandes" current={tab} tabs={[
 *   { key: "open", label: "En cours", count: 4, href: { pathname: "/batches", query: { tab: "open" } } }, …]} />
 * ```
 */
export function Tabs({ label, current, tabs }: {
  label: string;
  current: string;
  tabs: readonly { key: string; label: ReactNode; href: Href; count?: number }[];
}) {
  const bar = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  // T148: on the phone the current tab may sit past the bar's edge (the 5th of 6, step 3 at 375 px): scroll the bar, and
  // only the bar, to show it, at once (no animation). scrollIntoView would also scroll the page; a delta in screen
  // coordinates works the same in RTL, where scrollLeft runs negative. CSS scroll-initial-target is Chrome only.
  // T149: the first run is at hydration, which a tap on a tab can itself trigger, between its pointerdown and its click.
  // A bar already scrolled by then (swiped to reach that tab) is left where it is: moving it took the tab from under the
  // finger. A fresh bar starts at 0, in RTL too. Later runs (a client navigation) only move the bar if the tab is hidden.
  useEffect(() => {
    const nav = bar.current;
    const tab = nav?.querySelector("[aria-current=page]");
    const swiped = !mounted.current && nav?.scrollLeft;
    mounted.current = true;
    if (!nav || !tab || swiped) return;
    const [n, t] = [nav.getBoundingClientRect(), tab.getBoundingClientRect()];
    nav.scrollLeft += t.left < n.left ? t.left - n.left : Math.max(0, t.right - n.right);
  }, [current]);
  return (
    // The rule under the tabs is an inset shadow, under the current tab's own border: a -1px margin over a border-b
    // overflowed the bar by 1 px, and overflow-x makes it a vertical scroll (a scrollbar on Windows). The bar clips
    // what passes its edges, so a tab's focus ring is drawn inside the tab (WCAG 2.4.7).
    <nav ref={bar} aria-label={label} className="flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)] print:hidden">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          scroll={false}
          aria-current={tab.key === current ? "page" : undefined}
          className="inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-ink-2 hover:text-ink aria-[current=page]:border-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink focus-visible:-outline-offset-3!"
        >
          {tab.label}
          {tab.count !== undefined && <span className="rounded-full bg-card px-2 text-xs" dir="ltr">{tab.count}</span>}
        </Link>
      ))}
    </nav>
  );
}
