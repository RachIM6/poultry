import { expect, test, type Page } from "@playwright/test";
import { ownerWithFarm } from "./auth";

// Each page's <title> is its heading plus the app's name (src/i18n/page-title.ts): tabs, history, the installed
// window's title bar and Alt+Tab tell pages apart, and Next's route announcer reads the new title on client navigation.
const APP = "DigiAtlas-VOLAILLE";
/** A mark on the window that a full page load would wipe: the next navigation must be a client one. */
const mark = (page: Page) => page.evaluate(() => ((window as { kept?: true }).kept = true));
const kept = (page: Page) => page.evaluate(() => (window as { kept?: true }).kept);

test("signed-out pages have their own title, in French and in Arabic, and a link changes it", async ({ page }) => {
  await page.goto("/fr/offline");
  await expect(page).toHaveTitle(`Pas de connexion · ${APP}`);
  await page.goto("/ar/login");
  await expect(page).toHaveTitle(`تسجيل الدخول · ${APP}`);

  await page.goto("/fr/login");
  await expect(page).toHaveTitle(`Connexion · ${APP}`);
  await mark(page);
  await page.getByRole("link", { name: "Créer un compte" }).click();
  await expect(page).toHaveURL(/\/fr\/signup$/);
  await expect(page).toHaveTitle(`Créer un compte · ${APP}`);
  expect(await kept(page)).toBe(true);
});

test("a signed-in screen's title follows a client navigation", async ({ page }) => {
  await ownerWithFarm(page, "Ferme des titres");
  await expect(page).toHaveTitle(`Aujourd’hui · ${APP}`);
  await mark(page);
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Bandes", exact: true }).click();
  await expect(page).toHaveURL(/\/fr\/batches$/);
  await expect(page).toHaveTitle(`Bandes · ${APP}`);
  expect(await kept(page)).toBe(true);
});
