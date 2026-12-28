"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { parseCentimes } from "@/lib/kernel/money";
import type { TenantContext } from "@/lib/tenant";
import { payCreditExpense, payPlacement, recordAssociateMovement, recordTransferOnline, setDefaultTreasuryAccount } from "@/modules/finance";
import { getWriteContext, limitSignedIn } from "@/modules/identity";

export type TreasuryFormState = { ok?: boolean; messageKey?: string };

/** A payment form's fields, the signed-in context checked and rate-limited first; the amount in centimes. */
async function paymentFrom(form: FormData): Promise<{ failed: TreasuryFormState } | { ctx: TenantContext; fields: Record<string, unknown> }> {
  const h = await headers();
  const ctx = await getWriteContext(h);
  if (!ctx.ok) return { failed: { messageKey: `errors.${ctx.error}` } };
  if (await limitSignedIn("authenticated", h, ctx.value.userId)) return { failed: { messageKey: "errors.TOO_MANY_REQUESTS" } }; // rate-limiting.md §3 default
  const amount = parseCentimes(String(form.get("amount") ?? "").trim());
  if (amount === null) return { failed: { messageKey: "errors.INVALID_INPUT" } };
  const treasuryId = form.get("treasuryId");
  const fields = { id: form.get("id"), day: form.get("day"), amountCentimes: String(amount), paidWith: form.get("paidWith"), treasuryId: typeof treasuryId === "string" && treasuryId ? treasuryId : null };
  return { ctx: ctx.value, fields };
}

const outcome = (r: { ok: true } | { ok: false; error: string }): TreasuryFormState => {
  if (!r.ok) return { messageKey: `errors.${r.error}` };
  refresh();
  return { ok: true, messageKey: "Treasury.paid" };
};

// Server actions get Next's Origin check; finance still runs can() and Zod (poultry-auth §2).
export async function payPlacementAction(_: TreasuryFormState, form: FormData): Promise<TreasuryFormState> {
  const p = await paymentFrom(form);
  return "failed" in p ? p.failed : outcome(await payPlacement(p.ctx, { ...p.fields, batchId: form.get("batchId") }));
}

export async function payCreditExpenseAction(_: TreasuryFormState, form: FormData): Promise<TreasuryFormState> {
  const p = await paymentFrom(form);
  return "failed" in p ? p.failed : outcome(await payCreditExpense(p.ctx, { ...p.fields, expenseId: form.get("expenseId") }));
}

// §9 "Default cash box and bank account": the owner or a manager (finance.record, checked by finance). The page shows
// the new default once refreshed: no message.
export async function setDefaultTreasuryAction(_: TreasuryFormState, form: FormData): Promise<TreasuryFormState> {
  const h = await headers();
  const ctx = await getWriteContext(h);
  if (!ctx.ok) return { messageKey: `errors.${ctx.error}` };
  if (await limitSignedIn("authenticated", h, ctx.value.userId)) return { messageKey: "errors.TOO_MANY_REQUESTS" };
  const done = await setDefaultTreasuryAccount(ctx.value, form.get("treasuryId"));
  if (!done.ok) return { messageKey: `errors.${done.error}` };
  refresh();
  return { ok: true };
}

// §9 "Associate contributions": the owner only (finance.manage, checked by finance).
export async function recordAssociateAction(_: TreasuryFormState, form: FormData): Promise<TreasuryFormState> {
  const h = await headers();
  const ctx = await getWriteContext(h);
  if (!ctx.ok) return { messageKey: `errors.${ctx.error}` };
  if (await limitSignedIn("authenticated", h, ctx.value.userId)) return { messageKey: "errors.TOO_MANY_REQUESTS" };
  const amount = parseCentimes(String(form.get("amount") ?? "").trim());
  if (amount === null) return { messageKey: "errors.INVALID_INPUT" };
  const done = await recordAssociateMovement(ctx.value, { id: form.get("id"), day: form.get("day"), direction: form.get("direction"), amountCentimes: String(amount), treasuryId: form.get("treasuryId"), associate: form.get("associate") ?? null });
  if (!done.ok) return { messageKey: `errors.${done.error}` };
  refresh();
  return { ok: true, messageKey: "Treasury.associateSaved" };
}

// FN6 (T137): cash to the bank, from it, or between two accounts of a kind; the owner or a manager (finance.record,
// checked by finance as the sync mutation is). Online, as the page's other forms.
export async function recordTransferAction(_: TreasuryFormState, form: FormData): Promise<TreasuryFormState> {
  const h = await headers();
  const ctx = await getWriteContext(h);
  if (!ctx.ok) return { messageKey: `errors.${ctx.error}` };
  if (await limitSignedIn("authenticated", h, ctx.value.userId)) return { messageKey: "errors.TOO_MANY_REQUESTS" };
  const amount = parseCentimes(String(form.get("amount") ?? "").trim());
  if (amount === null) return { messageKey: "errors.INVALID_INPUT" };
  const done = await recordTransferOnline(ctx.value, { id: form.get("id"), day: form.get("day"), amountCentimes: String(amount), fromId: form.get("fromId"), toId: form.get("toId") });
  if (!done.ok) return { messageKey: `errors.${done.error}` };
  refresh();
  return { ok: true, messageKey: "Treasury.transferSaved" };
}
