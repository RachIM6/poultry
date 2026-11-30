import { expect, test } from "@playwright/test";
import { farmWithBatch, ownerWithFarm, scopeRemembered } from "./auth";

// Performance audit H1: the home sends the day's tasks without waiting for the books. The "Argent" card is its own
// Suspense boundary: the page's stream carries the card's placeholder (aria-busy) first, its figures in a later row.
test("the home streams the day's tasks before the money card's figures", async ({ page }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage en Flux");
  await scopeRemembered(page);
  await farmWithBatch(page);

  const html = await (await page.request.get("/fr/dashboard")).text();
  const placeholder = html.search(/aria-busy\\?"\s*:\s*true/);
  const figures = html.search(/href\\?"\s*:\s*\\?"\/fr\/treasury/); // the cash row's link (its label ships with the page's messages)
  expect(placeholder).toBeGreaterThan(-1);
  expect(figures).toBeGreaterThan(placeholder);

  await page.goto("/fr/dashboard");
  await expect(page.getByRole("link", { name: /Saisie du jour · Bâtiment 1/ })).toBeVisible({ timeout: 30_000 });
  // UX review A6: the strip's legend names only the states it shows: placed today (day 0), only days to come.
  await expect(page.getByRole("list", { name: "Légende" }).getByRole("listitem")).toHaveText(["À venir"]);
  await expect(page.getByRole("region", { name: "Argent" })).toContainText("Trésorerie disponible");
  await expect(page.getByRole("region", { name: "Argent" })).not.toHaveAttribute("aria-busy", "true");
});

// Mobile review: on 3G the server answers /dashboard seconds after the static shell, which showed nothing meanwhile.
// With JavaScript off, React never swaps the server's part in: what shows is what a phone shows until it arrives.
test("the home shows its frame before the server's part arrives", async ({ page, browser }) => {
  test.setTimeout(60_000);
  await ownerWithFarm(page, "Élevage Lent");
  const slow = await browser.newContext({ ...test.info().project.use, javaScriptEnabled: false, storageState: await page.context().storageState() });
  const home = await slow.newPage();
  await home.goto("/fr/dashboard");
  await expect(home.getByRole("heading", { level: 1, name: "Aujourd’hui" })).toBeVisible();
  await slow.close();
});
