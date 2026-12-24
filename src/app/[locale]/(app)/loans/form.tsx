"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { v7 as uuidv7 } from "uuid";
import { OfflineHint, unsent, useOnline } from "@/components/online";
import { useCloseSheet } from "@/components/sheet";
import { danger, field, primary, secondary, secondarySm } from "@/components/ui";
import { createLoanAction, createSubsidyAction, discardLoanAction, payInstallmentAction, receiveSubsidyAction, scheduleAction, type LoanState } from "./actions";

const row = "flex min-w-0 flex-col gap-1";
const wide = `${field} w-full min-w-0`; // a long option or a date never widens the form past the phone

/**
 * SPEC-finance FC2: the owner types a loan from its contract; its schedule comes back as a draft. The id is made once
 * per loan, so sending the form again creates one. Refused, the form keeps what was typed; saved, its sheet closes and the
 * draft shows on the page (tasks/plan-ui-cleanup.md §2.7).
 */
export function LoanForm({ today, banks }: { today: string; banks: { id: string; name: string }[] }) {
  const t = useTranslations();
  const [id, setId] = useState(() => uuidv7());
  const [opening, setOpening] = useState(false);
  const [state, setState] = useState<LoanState>({});
  const [pending, startTransition] = useTransition();
  const online = useOnline();
  const close = useCloseSheet();

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    startTransition(async () => {
      const created = await unsent(createLoanAction(data));
      setState(created);
      if (!created.ok) return;
      form.reset();
      setId(uuidv7());
      setOpening(false);
      close();
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <fieldset className="flex min-w-0 flex-col gap-3">
        <label className={row}>
          {t("Loans.lender")}
          <input name="lender" maxLength={120} required className={wide} />
        </label>
        <label className={row}>
          {t("Loans.bank")}
          <select name="treasuryId" required defaultValue="" className={wide}>
            <option value="" disabled>—</option>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" name="opening" checked={opening} onChange={(e) => setOpening(e.target.checked)} className="size-5 shrink-0" />
          {t("Loans.opening")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={row}>
            {t(opening ? "Loans.principalOpening" : "Loans.principal")}
            <input name="principal" inputMode="decimal" required dir="ltr" className={wide} />
          </label>
          <label className={row}>
            {t("Loans.rate")}
            <input name="rate" inputMode="decimal" required dir="ltr" className={wide} />
          </label>
          <label className={row}>
            {t("Loans.frequency")}
            <select name="frequency" required defaultValue="" className={wide}>
              <option value="" disabled>—</option>
              {(["monthly", "quarterly"] as const).map((f) => <option key={f} value={f}>{t(`Loans.frequencies.${f}`)}</option>)}
            </select>
          </label>
          <label className={row}>
            {t("Loans.installments")}
            <input name="installments" inputMode="numeric" pattern="\d+" dir="ltr" required className={wide} />
          </label>
          <label className={row}>
            {t("Loans.deferral")}
            <input name="deferral" inputMode="numeric" pattern="\d+" dir="ltr" defaultValue={0} className={wide} />
          </label>
          {!opening && (
            <label className={row}>
              {t("Loans.disbursedOn")}
              <input type="date" name="disbursedOn" max={today} required className={wide} />
            </label>
          )}
          <label className={row}>
            {t("Loans.firstDueOn")}
            <input type="date" name="firstDueOn" required className={wide} />
          </label>
        </div>
        {state.messageKey && <p role={state.ok ? "status" : "alert"} className={state.ok ? undefined : danger}>{t(state.messageKey)}</p>}
        <OfflineHint online={online} />
        <button type="submit" disabled={pending || !online} className={primary}>{t("Loans.save")}</button>
      </fieldset>
    </form>
  );
}

/**
 * SPEC-finance FC2 (T106): the owner records a subsidy, received or only granted (FQ17, T122), with the register's
 * assets it finances. The id is made once per subsidy, so sending the form again records one. Refused, the form keeps what was typed;
 * saved, its sheet closes.
 */
export function SubsidyForm({ today, banks, assets }: { today: string; banks: { id: string; name: string }[]; assets: { id: string; label: string }[] }) {
  const t = useTranslations();
  const [id, setId] = useState(() => uuidv7());
  const [state, setState] = useState<LoanState>({});
  const [pending, startTransition] = useTransition();
  const online = useOnline();
  const close = useCloseSheet();

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    startTransition(async () => {
      const created = await unsent(createSubsidyAction(data));
      setState(created);
      if (!created.ok) return;
      form.reset();
      setId(uuidv7());
      close();
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <fieldset className="flex min-w-0 flex-col gap-3">
        <label className={row}>
          {t("Subsidies.label")}
          <input name="label" maxLength={120} required className={wide} />
        </label>
        <label className={row}>
          {t("Subsidies.grantor")}
          <input name="grantor" maxLength={120} required className={wide} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={row}>
            {t("Subsidies.amount")}
            <input name="amount" inputMode="decimal" required dir="ltr" className={wide} />
          </label>
          <div className={row}>
            <label htmlFor={`${id}-received`}>{t("Subsidies.receivedOn")}</label>
            <input id={`${id}-received`} type="date" name="receivedOn" max={today} aria-describedby={`${id}-received-hint`} className={wide} />
            <span id={`${id}-received-hint`} className="text-sm text-ink-2">{t("Subsidies.receivedHint")}</span>
          </div>
        </div>
        <div className={row}>
          <label htmlFor={`${id}-granted`}>{t("Subsidies.grantedOn")}</label>
          <input id={`${id}-granted`} type="date" name="grantedOn" max={today} aria-describedby={`${id}-granted-hint`} className={wide} />
          <span id={`${id}-granted-hint`} className="text-sm text-ink-2">{t("Subsidies.grantedHint")}</span>
        </div>
        <label className={row}>
          {t("Subsidies.bank")}
          <select name="treasuryId" required defaultValue="" className={wide}>
            <option value="" disabled>—</option>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1">{t("Subsidies.assets")}</legend>
          {assets.map((a) => (
            <label key={a.id} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" name="assetId" value={a.id} className="size-5 shrink-0" />
              {a.label}
            </label>
          ))}
        </fieldset>
        <div className={row}>
          <label htmlFor={`${id}-inalienable`}>{t("Subsidies.inalienableYears")}</label>
          <input id={`${id}-inalienable`} name="inalienableYears" inputMode="numeric" pattern="\d+" dir="ltr" aria-describedby={`${id}-inalienable-hint`} className={wide} />
          <span id={`${id}-inalienable-hint`} className="text-sm text-ink-2">{t("Subsidies.inalienableHint")}</span>
        </div>
        {state.messageKey && <p role={state.ok ? "status" : "alert"} className={state.ok ? undefined : danger}>{t(state.messageKey)}</p>}
        <OfflineHint online={online} />
        <button type="submit" disabled={pending || !online} className={primary}>{t("Subsidies.save")}</button>
      </fieldset>
    </form>
  );
}

/** FC2: a draft's rows, adjusted to the bank's table, saved or confirmed. Refused, the rows keep what was typed. */
export function ScheduleForm({ loanId, children }: { loanId: string; children: ReactNode }) {
  const t = useTranslations();
  const [state, setState] = useState<LoanState>({});
  const [pending, startTransition] = useTransition();
  const online = useOnline();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(async () => setState(await unsent(scheduleAction(data))));
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <input type="hidden" name="loanId" value={loanId} />
      {children}
      {state.messageKey && <p role={state.ok ? "status" : "alert"} className={state.ok ? undefined : danger}>{t(state.messageKey)}</p>}
      <OfflineHint online={online} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" name="intent" value="save" disabled={pending || !online} className={secondary}>{t("Loans.saveRows")}</button>
        <button type="submit" name="intent" value="confirm" disabled={pending || !online} className={primary}>{t("Loans.confirm")}</button>
      </div>
    </form>
  );
}

const ACTIONS = { pay: payInstallmentAction, discard: discardLoanAction, receive: receiveSubsidyAction };

/** An installment marked paid, a draft thrown away or a granted subsidy received: the server-rendered fields, sent to the server action. */
export function LoanActionForm({ kind, submit, children }: { kind: keyof typeof ACTIONS; submit: string; children: ReactNode }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(ACTIONS[kind], {});
  const online = useOnline();
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      {children}
      <button type="submit" disabled={pending || !online} className={secondarySm}>{submit}</button>
      {state.messageKey && <p role={state.ok ? "status" : "alert"} className={`basis-full ${state.ok ? "" : danger}`}>{t(state.messageKey)}</p>}
    </form>
  );
}
