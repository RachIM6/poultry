import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { DisposalScreen } from "@/components/biosecurity";
import { Page } from "@/components/page";
import { ClientMessages } from "@/i18n/client-messages";
import type { MessagePath } from "@/i18n/pick";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Disposal.title");

// What this page's client components read (src/i18n/client-messages.tsx).
const MESSAGES: MessagePath[] = ["Biosecurity", "Cleanout", "Disposal", "Expenses.kinds", "Farms.saveFailed", "Farms.saved", "Files", "Nav", "Offline", "Sale.method", "Sale.methods", "Sync.login", "Sync.firstPull", "Sync.firstPullOffline", "Sync.signedOut", "Treasury.default", "Ui", "Visitors", "errors"];

// A static shell, precached by the service worker (src/app/serwist): farms, batches, daily entries, disposals and manure come from IndexedDB (poultry-pwa §0.3).
// Wide screens: each log's form beside its history (DisposalScreen).
export default function DisposalPage() {
  const t = useTranslations();
  return (
    <ClientMessages paths={MESSAGES}>
      <Page width="wide" back="/more" title={t("Disposal.title")}>
        {/* the screen reads its ?tab= and ?page= */}
        <Suspense>
          <DisposalScreen />
        </Suspense>
      </Page>
    </ClientMessages>
  );
}
