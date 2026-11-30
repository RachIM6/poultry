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
  const t = await getTranslations({ locale, namespace: "App" });

  const manifest: MetadataRoute.Manifest = {
    id: "/",
    name: t("name"),
    short_name: t("shortName"), // the label under the phone icon
    description: t("description"),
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
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return Response.json(manifest, { headers: { "Content-Type": "application/manifest+json" } });
}
