"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import { field } from "@/components/ui";
import { accountsToChoose, type TreasuryAccountDto, type TreasuryKind } from "@/modules/finance/shared";

/**
 * SPEC-finance §9 "Cash box or bank account on the forms" (T132): the cash box or bank account the money went through,
 * offered only when the organisation has two or more of that kind on the phone (the accounts reach only `money.read`
 * roles). "Par défaut" sends none: the server's default rule, as before. Read from the form as `treasuryId`.
 */
export function TreasuryChoice({ accounts, kind, defaultValue }: { accounts: readonly TreasuryAccountDto[]; kind: TreasuryKind | null; defaultValue?: string | null }) {
  const t = useTranslations();
  const id = useId();
  const choices = accountsToChoose(accounts, kind).sort((x, y) => x.name.localeCompare(y.name)); // by name, as the quick-expense form lists them
  if (!kind || choices.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id}>{t(`Expenses.kinds.${kind}`)}</label>
      <select key={kind} id={id} name="treasuryId" defaultValue={defaultValue ?? ""} className={field}>
        <option value="">{t("Treasury.default")}</option>
        {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </div>
  );
}
