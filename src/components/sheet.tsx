"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useInline } from "@/components/focus";
import { ghost, secondarySm, warn } from "@/components/ui";

// tasks/plan-ui-cleanup.md §2.7: an occasional form in a native modal <dialog>, which makes the page behind it inert
// and keeps Tab inside it: a side sheet from lg, a bottom sheet on the phone. No dependency. The page lists "Ui" in its
// ClientMessages. In /batches it loads with the lazy section chunks, never in the first load.

const Close = createContext<() => void>(() => {});

/** In a sheet's form: closes the sheet, e.g. once the form has saved. */
export const useCloseSheet = () => useContext(Close);

/**
 * Open while `open`: Escape and the close button call `onClose`, which sets `open` to false. Shown, the first field takes
 * the focus. Where the focus goes back is the opener's job: `useInline` (focus.ts) does it, as `SheetButton` below.
 * `wide`: from lg, room for a form laid out as a table (the journal entry's lines), not a column of fields' 448 px.
 */
export function Sheet({ open, onClose, title, wide, children }: { open: boolean; onClose: () => void; title: ReactNode; wide?: boolean; children: ReactNode }) {
  return open ? <Dialog onClose={onClose} title={title} wide={wide}>{children}</Dialog> : null;
}

// Mounted while open: what was typed, and the question, start afresh each time.
function Dialog({ onClose, title, wide, children }: { onClose: () => void; title: ReactNode; wide?: boolean; children: ReactNode }) {
  const t = useTranslations("Ui");
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const typed = useRef(false);
  const hiding = useRef(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    hiding.current = false;
    dialog.showModal(); // focuses the close button, the first control
    // A phone: the heading, so the keyboard doesn't open over the sheet and its Save button. A mouse: the first field.
    const coarse = matchMedia("(pointer: coarse)").matches;
    dialog.querySelector<HTMLElement>(coarse ? "h2" : "input:not([type=hidden]), select, textarea")?.focus();
    // Next keeps a page we leave hidden in the document (cacheComponents): an open modal there would leave the page shown
    // inert. Closed here, it opens again when the page comes back (the effect runs again, the sheet still mounted); so this
    // close doesn't call `onClose`.
    return () => {
      hiding.current = true;
      dialog.close();
    };
  }, []);
  useEffect(() => {
    if (asking) ref.current?.querySelector<HTMLElement>("[data-keep]")?.focus();
  }, [asking]);
  return (
    // Any native close (Escape, the phone's back gesture, with or without `cancel`) fires `close` a task later: it calls
    // `onClose`, unless it was the cleanup's, or the sheet was shown again meanwhile (React's StrictMode double run). Once
    // something was typed, `cancel` asks first (a second Escape closes: Chrome allows one held cancel per user action).
    // The close button unmounts it.
    <dialog
      ref={ref}
      aria-labelledby={id}
      onInput={() => (typed.current = true)}
      onCancel={(e) => {
        if (!typed.current || asking) return;
        e.preventDefault();
        setAsking(true);
      }}
      onClose={(e) => {
        const ours = hiding.current || e.currentTarget.open;
        hiding.current = false;
        if (!ours) onClose();
      }}
      className={`inset-x-0 bottom-0 top-auto m-0 max-h-[90dvh] w-full max-w-full scroll-pb-24 overflow-y-auto overscroll-contain rounded-t-[18px] bg-card p-4 px-[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] text-ink backdrop:bg-ink/40 lg:inset-y-0 lg:start-auto lg:end-0 lg:h-dvh lg:max-h-none lg:rounded-none lg:rounded-s-[18px] lg:p-6 ${wide ? "lg:w-[40rem] xl:w-[48rem]" : "lg:w-[28rem]"}`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id={id} tabIndex={-1} className="text-lg font-semibold">{title}</h2>
        <button type="button" aria-label={t("close")} onClick={onClose} className={`${ghost} min-w-11 lg:min-w-8`}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {asking && (
        <div role="alert" className={`${warn} mb-4 flex flex-wrap items-center gap-2`}>
          <p className="flex-1">{t("discardAsk")}</p>
          <button type="button" data-keep onClick={() => setAsking(false)} className={secondarySm}>{t("keepEditing")}</button>
          <button type="button" onClick={onClose} className={secondarySm}>{t("discard")}</button>
        </div>
      )}
      <Close value={onClose}>{children}</Close>
    </dialog>
  );
}

/**
 * The opener and its sheet. A server page passes its server-action form as `children`; the form calls `useCloseSheet()`
 * once it has saved. On close the focus goes back to this button.
 * ```tsx
 * <SheetButton label="Apport ou retrait" title="Apport ou retrait"><MovementForm … /></SheetButton>
 * ```
 */
export function SheetButton({ label, title, className = secondarySm, children }: { label: ReactNode; title: ReactNode; className?: string; children: ReactNode }) {
  const { open, opener, close } = useInline<"sheet">();
  return (
    <>
      <button type="button" aria-haspopup="dialog" className={className} {...opener("sheet")}>{label}</button>
      <Sheet open={open === "sheet"} onClose={close} title={title}>{children}</Sheet>
    </>
  );
}
