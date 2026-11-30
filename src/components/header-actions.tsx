"use client";

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Into the page header's actions (the shell's `<span data-actions>`): the openers need the screen's data and state. The
 * slot is looked up in this screen's own `<main>`, never by id: Next keeps up to 3 earlier pages hidden in the document
 * (cacheComponents, React Activity), each with its slot.
 */
export function HeaderActions({ children }: { children: ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const slot = anchor?.closest("main")?.querySelector("[data-actions]");
  return (
    <>
      <span hidden ref={setAnchor} />
      {slot && createPortal(children, slot)}
    </>
  );
}
