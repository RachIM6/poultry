"use client";

import { useTranslations } from "next-intl";
import { danger, done } from "@/components/ui";

// A save's result, by its message key: « Enregistré » in olive, anything else (a full phone's storage, a refused
// value) as an alert, never dressed as a success. Its own file: /batches ships it (JS budget, SPEC §9.3).
export function SaveStatus({ message }: { message?: string }) {
  const t = useTranslations();
  if (!message) return null;
  return message === "Farms.saved" ? <p role="status" className={done}>{t(message)}</p> : <p role="alert" className={danger}>{t(message)}</p>;
}
