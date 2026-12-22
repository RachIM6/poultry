"use client";

import type { Payload } from "altcha-lib";
import { useLocale, useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { postJson, rememberSignedIn } from "@/lib/api";
import { CaptchaField } from "@/components/captcha-field";
import { danger, primary as button } from "@/components/ui";


export function LoginForm() {
  const t = useTranslations();
  const locale = useLocale();
  const [phone, setPhone] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<Payload>();
  const [captchaKey, setCaptchaKey] = useState(0);
  const [verifyCaptcha, setVerifyCaptcha] = useState(false); // after 3 wrong codes the server asks for one (T26)

  const submit = (run: (form: HTMLFormElement) => Promise<void>) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    await run(e.currentTarget);
    setBusy(false);
  };

  // The number is read from the form, not kept in state while typing: on a slow phone it can be typed before React
  // hydrates, and the re-render when the captcha is solved would otherwise wipe it.
  const sendCode = submit(async (form) => {
    const typed = String(new FormData(form).get("phone") ?? "");
    setPhone(typed);
    const res = await postJson("/api/auth/request-code", { phone: typed, captcha });
    setCaptcha(undefined); // single use: the next request needs a new one
    if (res.status === 202) setStep("code");
    else {
      setError(res.messageKey);
      setCaptchaKey((n) => n + 1);
    }
  });

  const verify = submit(async (form) => {
    const code = new FormData(form).get("code");
    const res = await postJson("/api/auth/verify-code", { phone, code, locale, captcha });
    // A full load, not a client navigation: Next's router cache would keep the previous user's pages for the back button.
    if (res.status === 200) return rememberSignedIn().then(() => window.location.replace(`/${locale}/dashboard`));
    setError(res.messageKey);
    if (res.messageKey === "errors.CAPTCHA_REQUIRED") setVerifyCaptcha(true);
    setCaptcha(undefined); // single use: a new one for the next try
    setCaptchaKey((n) => n + 1);
  });

  const big = "h-[60px] rounded-2xl border-2 border-ink bg-card px-4 text-[22px] font-medium text-ink placeholder:text-muted";
  return step === "phone" ? (
    <form onSubmit={sendCode} className="flex flex-1 flex-col gap-2.5">
      <label htmlFor="phone" className="text-lg font-semibold">{t("Login.phoneLabel")}</label>
      <input
        id="phone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        dir="ltr"
        required
        // UX hint only: the server decides (src/modules/identity/domain/phone-number.ts).
        pattern="\s*(\+212|00212|212|0)[\s.\-]*[67]([\s.\-]*\d){8}\s*"
        placeholder="06 12 34 56 78"
        defaultValue={phone}
        aria-describedby="phone-hint"
        className={big}
      />
      <p id="phone-hint" className="text-sm text-muted">{t("Login.phoneHint")}</p>
      <CaptchaField key={captchaKey} onSolved={setCaptcha} />
      {error && <p role="alert" className={danger}>{t(error)}</p>}
      <div className="mt-auto flex flex-col gap-3 pt-6">
        <button type="submit" disabled={busy || !captcha} className={button}>{t("Login.sendCode")}</button>
        <p className="text-center text-[13px] text-muted">{t("Login.noPassword")}</p>
      </div>
    </form>
  ) : (
    <form onSubmit={verify} className="flex flex-1 flex-col gap-3">
      <p role="status" className="text-base text-ink-2">{t("Login.codeSent")}</p>
      <label htmlFor="code" className="text-lg font-semibold">{t("Login.codeLabel")}</label>
      <input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        dir="ltr"
        required
        pattern="\d{6}"
        maxLength={6}
        placeholder="••••••"
        className={`${big} h-16 text-center text-[28px] font-semibold tracking-[0.5em]`}
      />
      {verifyCaptcha && <CaptchaField key={captchaKey} onSolved={setCaptcha} />}
      {error && <p role="alert" className={danger}>{t(error)}</p>}
      <button type="button" onClick={() => setStep("phone")} className="self-end min-h-11 underline underline-offset-4">
        {t("Login.changeNumber")}
      </button>
      <button type="submit" disabled={busy || (verifyCaptcha && !captcha)} className={`${button} mt-auto`}>{t("Login.verify")}</button>
    </form>
  );
}
