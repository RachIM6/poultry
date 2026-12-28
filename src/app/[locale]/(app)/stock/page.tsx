import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { Page } from "@/components/page";
import { StockScreen } from "@/components/stock";
import { ClientMessages } from "@/i18n/client-messages";
import type { MessagePath } from "@/i18n/pick";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Stock.title");

// What this page's client components read (src/i18n/client-messages.tsx).
const MESSAGES: MessagePath[] = ["Expenses.kinds", "Farms.saveFailed", "Farms.saved", "Farms.title", "Stock", "Sync.login", "Sync.firstPull", "Sync.firstPullOffline", "Sync.signedOut", "Treasury.default", "Ui", "errors"];

// A static shell, precached by the service worker (src/app/serwist): stock comes from IndexedDB (poultry-pwa §0.3).
// One of the nav's tabs: no back link. The screen puts its openers in the header's `<span data-actions>` and reads its tab and page (?tab=, ?page=).
export default function Stock() {
  const t = useTranslations();
  return (
    <ClientMessages paths={MESSAGES}>
      <Page width="wide" title={t("Stock.title")} actions={<span data-actions className="contents" />}>
        <Suspense>
          <StockScreen />
        </Suspense>
      </Page>
    </ClientMessages>
  );
}
