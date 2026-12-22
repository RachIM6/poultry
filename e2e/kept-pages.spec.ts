import { expect, test } from "@playwright/test";
import { farmWithBatch, ownerWithFarm, scopeRemembered } from "./auth";

// Next keeps up to 3 earlier pages hidden in the document (cacheComponents, React Activity): a screen's header actions
// go into its own page's header, and a sheet left open on the page we leave doesn't make the page shown inert.
test("header actions land on the page shown; a sheet left open doesn't block the page back is on", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage des Pages");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await page.goto("/fr/stock");
  // The header of the page shown (a hidden page's <main> is left out by getByRole).
  const actions = page.getByRole("main").locator("header button");
  const stock = ["Corriger le stock", "Ajouter un article", "Enregistrer un achat"];
  await expect(actions).toHaveText(stock);
  const tabs = page.getByRole("navigation", { name: "Navigation principale" });
  await tabs.getByRole("link", { name: "Plus" }).click();
  await page.getByRole("link", { name: "Documents et échéances" }).click();
  await expect(page).toHaveURL(/\/fr\/documents$/);
  await page.getByRole("button", { name: "Ajouter un document" }).click();
  const sheet = page.getByRole("dialog", { name: "Ajouter un document" });
  await expect(sheet).toBeVisible();
  // /stock is still in the document, hidden, with its own slot: its openers stay there (with one id for every page's
  // slot, the hidden /stock's re-rendered into this header).
  await expect(actions).toHaveText(["Ajouter un document"]);

  await page.goBack(); // the sheet was open on /documents, now hidden: its modal is closed
  await expect(page).toHaveURL(/\/fr\/more$/);
  await page.getByRole("link", { name: "Documents et échéances" }).click(); // the page shown takes clicks: it isn't inert
  await expect(page).toHaveURL(/\/fr\/documents$/);
  // /documents comes back with its sheet open, modal again (left open while hidden, it came back as a plain dialog):
  // the page behind is inert and Escape closes it.
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((d) => d.matches(":modal"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await tabs.getByRole("link", { name: "Stock" }).click();
  await expect(page).toHaveURL(/\/fr\/stock$/);
  await expect(actions).toHaveText(stock);
});
