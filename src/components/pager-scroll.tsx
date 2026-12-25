"use client";

import { useEffect, useRef } from "react";

// The page a pager link was followed to: the list it pages, once shown, scrolls back to its top. Module state: a server
// page remounts with its new `?page=`, a client list only re-renders; both run the effect below.
let followed: number | null = null;

/**
 * In the Pager's nav (pager.tsx): after « Suivant » or a page number, the list (the nav's previous sibling) comes back
 * into view when its top is above the screen, instead of leaving the reader at the bottom of the page.
 */
export function PagerScroll({ page }: { page: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const nav = ref.current?.parentElement;
    const follow = (e: MouseEvent) => {
      const to = (e.target as Element).closest<HTMLElement>("a[data-page]")?.dataset.page;
      if (to) followed = Number(to);
    };
    nav?.addEventListener("click", follow);
    return () => nav?.removeEventListener("click", follow);
  }, []);
  useEffect(() => {
    if (followed !== page) return; // ponytail: two pagers on one screen, both at this page: the first one scrolls
    followed = null;
    const nav = ref.current?.parentElement;
    const list = nav?.previousElementSibling ?? nav?.parentElement;
    if (list && list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: "start" });
  }, [page]);
  return <span ref={ref} hidden />;
}
