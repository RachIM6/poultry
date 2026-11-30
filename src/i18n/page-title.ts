import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { MessagePath } from "./pick";

/**
 * A page's generateMetadata: its tab title, the message its heading shows (the root layout appends the app's name).
 * The locale is the [locale] root param (src/i18n/request.ts), known at build time, so static shells stay static.
 */
export const pageTitle = (key: MessagePath) => async (): Promise<Metadata> => ({ title: (await getTranslations())(key) });
