import { getTranslations } from "next-intl/server";
import { SignupForm } from "@/components/account-forms";
import { AuthPage } from "@/components/auth-page";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Account.signupTitle");

// ADR-015: a new owner creates an account, then onboards their organisation.
export default async function Signup() {
  const t = await getTranslations("Account");
  return (
    <AuthPage title={t("signupTitle")} intro={t("signupIntro")}>
      <SignupForm />
    </AuthPage>
  );
}
