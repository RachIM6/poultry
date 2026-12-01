import type { MetadataRoute } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { dirOf, routing } from "@/i18n/routing";

// One manifest per locale (app/manifest.ts can't vary by locale): the home-screen icon must start
// on /ar or /fr directly, because the / → locale redirect runs on the server and fails offline. It reads no request
// data: both are built at build time.
export const generateStaticParams = () => routing.locales.map((locale) => ({ locale }));

export async function GET(_: Request, { params }: RouteContext<"/[locale]/manifest.webmanifest">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return new Response(null, { status: 404 });
  const t = await getTranslations({ locale });
  const icon192 = { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" };

  const manifest: MetadataRoute.Manifest = {
    id: "/",
    name: t("App.name"),
    short_name: t("App.shortName"), // the label under the phone icon
    description: t("App.description"),
    lang: locale,
    dir: dirOf(locale),
    // The installed app opens on the farmer's day: online, the dashboard (money card, alerts; the login when signed
    // out); offline, the worker answers it with its precached twin /today (src/sw.ts fallbacks).
    start_url: `/${locale}/dashboard`,
    scope: "/",
    display: "standalone",
    background_color: "#f5f3ee",
    theme_color: "#24211c",
    icons: [
      icon192,
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      // The egg and its ridge as one silhouette, for the places that tint icons (themed Android icons, notifications).
      { src: "/icons/icon-monochrome.png", sizes: "512x512", type: "image/png", purpose: "monochrome" },
    ],
    // A long press on the home-screen icon. Precached shells (src/app/serwist), so they open offline; the start screen,
    // already the icon itself, isn't repeated here.
    shortcuts: [
      { name: t("Nav.batches"), url: `/${locale}/batches`, icons: [icon192] },
      { name: t("Nav.stock"), url: `/${locale}/stock`, icons: [icon192] },
      { name: t("More.sync"), url: `/${locale}/sync`, icons: [icon192] },
    ],
    // Chrome's richer install dialog: « Aujourd'hui » of the demo farm (prisma/demo.ts), on a phone and a computer. French
    // screens for both locales; not precached (src/app/serwist).
    screenshots: [
      { src: "/screenshots/narrow.png", sizes: "1080x1920", type: "image/png", form_factor: "narrow", label: t("Nav.today") },
      { src: "/screenshots/wide.png", sizes: "1280x720", type: "image/png", form_factor: "wide", label: t("Nav.today") },
    ],
  };
  return Response.json(manifest, { headers: { "Content-Type": "application/manifest+json" } });
}
