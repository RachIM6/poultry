import { useTranslations } from "next-intl";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Page } from "@/components/page";
import { SyncPanel } from "@/components/sync-status";
import { ClientMessages } from "@/i18n/client-messages";
import type { MessagePath } from "@/i18n/pick";
import { pageTitle } from "@/i18n/page-title";

export const generateMetadata = pageTitle("Sync.title");

// What this page's client components read (src/i18n/client-messages.tsx).
const MESSAGES: MessagePath[] = [
  "Bank.amount", "Batches.house", "Close.quantity", "Compare", "Count.eggs", "Day", "EggSale",
  "Expenses.categories.water", "Install.title", "LocaleSwitcher", "Nav", "Origin", "Sale.birds", "Sale.buyer", "Sale.price", "Sale.pricing",
  "Stock.item", "Stock.supplier", "Sync", "VetVisit", "Weighing", "errors",
];

// A static shell, precached by the service worker (src/app/serwist): it must not read cookies or headers, so the
// signed-in user's data comes from IndexedDB on the client (poultry-pwa §0.3).
export default function Sync() {
  const t = useTranslations();
  return (
    <ClientMessages paths={MESSAGES}>
      <Page width="wide" back="/dashboard" title={t("Sync.title")} actions={<LocaleSwitcher />}>
        <SyncPanel />
      </Page>
    </ClientMessages>
  );
}
