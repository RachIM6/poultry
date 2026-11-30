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
  await expect(page.getByRole("button", { name: "Ajouter un article" })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Navigation principale" });
  await tabs.getByRole("link", { name: "Plus" }).click();
  await page.getByRole("link", { name: "Documents et échéances" }).click();
  await expect(page).toHaveURL(/\/fr\/documents$/);
  // /stock is still in the document, hidden, with its own header slot: the opener is in this page's header.
  await page.getByRole("main").getByRole("button", { name: "Ajouter un document" }).click();
  await expect(page.getByRole("dialog", { name: "Ajouter un document" })).toBeVisible();

  await page.goBack(); // the sheet was open on /documents, now hidden
  await expect(page).toHaveURL(/\/fr\/more$/);
  await tabs.getByRole("link", { name: "Stock" }).click(); // the page shown takes clicks: it isn't inert
  await expect(page).toHaveURL(/\/fr\/stock$/);
  await expect(page.getByRole("main").getByRole("button", { name: "Ajouter un article" })).toBeVisible();
});
