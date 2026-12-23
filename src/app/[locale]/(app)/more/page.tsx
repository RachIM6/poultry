import { useTranslations } from "next-intl";
import { MORE_MESSAGES } from "@/components/more-groups";
import { MoreLinks } from "@/components/more-links";
import { ClientMessages } from "@/i18n/client-messages";
import type { MessagePath } from "@/i18n/pick";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Nav.more");

// What this page's client components read (src/i18n/client-messages.tsx).
const MESSAGES: MessagePath[] = [...MORE_MESSAGES, "Sync.login", "Sync.signedOut"];

// The "Plus" tab (tasks/plan-ui.md U2): every screen that isn't a tab, by role. A static shell, precached by the service
// worker (src/app/serwist), so the phone reaches the offline screens it lists; the role comes from the phone's database,
// as in the wide sidebar. The language and the sign-out are in the header's account menu (U20).
export default function More() {
  const t = useTranslations("Nav");
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-4">
      <h1 className="text-2xl font-semibold">{t("more")}</h1>
      <ClientMessages paths={MESSAGES}>
        <MoreLinks />
      </ClientMessages>
    </main>
  );
}
