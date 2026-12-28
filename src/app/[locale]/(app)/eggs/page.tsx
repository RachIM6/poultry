import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { EggStockScreen } from "@/components/egg-stock";
import { Page } from "@/components/page";
import { ClientMessages } from "@/i18n/client-messages";
import type { MessagePath } from "@/i18n/pick";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("EggStock.title");

// What this page's client components read (src/i18n/client-messages.tsx).
const MESSAGES: MessagePath[] = ["Closing", "EggSale", "EggStock", "Expenses.kinds", "Farms.saveFailed", "Farms.saved", "Nav", "Sale", "Sync.login", "Sync.firstPull", "Sync.firstPullOffline", "Sync.signedOut", "Treasury.default", "Ui", "errors"];

// A static shell, precached by the service worker (src/app/serwist): the egg stock comes from IndexedDB (SPEC-m3 E4).
// The screen puts its opener in the header's `<span data-actions>` and reads its page (?page=).
export default function Eggs() {
  const t = useTranslations();
  return (
    <ClientMessages paths={MESSAGES}>
      <Page width="wide" back="/more" title={t("EggStock.title")} actions={<span data-actions className="contents" />}>
        <Suspense>
          <EggStockScreen />
        </Suspense>
      </Page>
    </ClientMessages>
  );
}
