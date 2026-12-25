import type { Metadata, Viewport } from "next";
import { Readex_Pro } from "next/font/google";
import { locale } from "next/root-params";
import { getTranslations } from "next-intl/server";
import { DIGITS_SCRIPT } from "@/components/digits";
import { CAPTURE_SCRIPT } from "@/components/install-prompt";
import { PwaProvider } from "@/components/pwa-provider";
import { NAV_SCRIPT } from "@/components/nav-mode";
import { ClientMessages } from "@/i18n/client-messages";
import { dirOf, routing } from "@/i18n/routing";
import { StrictMessages } from "@/i18n/strict-messages";
import "./globals.css";

// Readex Pro (Arabic + Latin), self-hosted by next/font: the design canvas's one UI face.
const readex = Readex_Pro({ subsets: ["arabic", "latin"], variable: "--font-readex" });

export const generateStaticParams = () => routing.locales.map((locale) => ({ locale }));

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App");
  return {
    // Each page names itself (src/i18n/page-title.ts): tabs, history and the route announcer tell pages apart.
    title: { template: `%s · ${t("name")}`, default: t("name") },
    description: t("description"),
    manifest: `/${await locale()}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: t("name") },
    // Set here, icons replace the app/icon.svg file convention: list it too. Next adds app/favicon.ico first.
    icons: { icon: { url: "/icon.svg", type: "image/svg+xml" }, apple: "/icons/apple-touch-icon.png" },
  };
}

// viewportFit cover: the page fills an iPhone's screen, globals.css pads it off the notch and the home indicator
// (env() is 0 elsewhere). resizes-content: on Android the keyboard shrinks the page, so a bottom sheet and its Save
// button sit above the keyboard instead of under it (Chrome's default only shrinks the visual viewport; iOS ignores it).
export const viewport: Viewport = { themeColor: "#24211c", viewportFit: "cover", interactiveWidget: "resizes-content" };

// Unknown locales 404 in i18n/request.ts, which runs before anything below renders.
export default async function RootLayout({ children }: LayoutProps<"/[locale]">) {
  const lang = await locale();
  return (
    // suppressHydrationWarning: NAV_SCRIPT may set data-nav on <html> before React hydrates it (this element only).
    <html lang={lang} dir={dirOf(lang)} className={`${readex.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        {/* Inline, not a client component: catches the install offer even before hydration (no JS bundle cost). */}
        <script dangerouslySetInnerHTML={{ __html: CAPTURE_SCRIPT }} />
        {/* The folded sidebar, before the first paint (nav-mode.ts). */}
        <script dangerouslySetInnerHTML={{ __html: NAV_SCRIPT }} />
        {/* Arabic-script digits typed in a number field become ASCII (digits.ts). */}
        <script dangerouslySetInnerHTML={{ __html: DIGITS_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        {/* What the layouts' client components read (PwaProvider, AppNav, the error boundary); pages add theirs. */}
        <ClientMessages paths={["Nav", "Offline", "Pwa", "Sync.refused"]}>
          <StrictMessages>
            <PwaProvider>{children}</PwaProvider>
          </StrictMessages>
        </ClientMessages>
      </body>
    </html>
  );
}
