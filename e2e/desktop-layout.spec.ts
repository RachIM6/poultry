import { expect, test } from "@playwright/test";
import { ownerWithFarm, pushAs, scopeRemembered } from "./auth";

// The desktop review (fix/desktop-layout): a mouse and a keyboard on a laptop screen, not the phone the other specs use.
test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

test("the pager brings the list back into view instead of leaving the reader at the bottom", async ({ page }) => {
  await page.goto("/fr/ui-kit");
  const pager = page.getByRole("navigation", { name: "Pagination" });
  await pager.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(200); // 25 rows: the pager is below the fold
  await pager.getByRole("link", { name: "Suivant" }).click();
  await expect(pager).toContainText("26–50 sur 132");
  await expect(page.getByRole("cell", { name: "Ligne 26", exact: true })).toBeInViewport();
  await expect(page.locator("table:visible thead th").first()).toBeInViewport();
  // Back: the browser's own scroll, nothing added
  await page.goBack();
  await expect(pager).toContainText("1–25 sur 132");
});

test("a long loan schedule keeps its column headings in view while it scrolls", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage des Échéances");
  await scopeRemembered(page);
  await pushAs(page, [{ type: "finance.createTreasuryAccount", payload: { id: crypto.randomUUID(), kind: "bank", name: "Banque Populaire" } }]);

  await page.goto("/fr/loans");
  await page.getByRole("button", { name: "Ajouter un emprunt" }).click();
  const form = page.getByRole("dialog", { name: "Ajouter un emprunt" });
  await form.getByLabel("Prêteur").fill("Crédit Agricole du Maroc");
  await form.getByLabel("Compte bancaire du déblocage et des échéances").selectOption({ label: "Banque Populaire" });
  await form.getByLabel("Capital emprunté").fill("100 000");
  await form.getByLabel("Taux annuel du contrat, en %").fill("5,55");
  await form.getByLabel("Périodicité").selectOption("monthly");
  await form.getByLabel("Nombre d’échéances de capital").fill("36");
  await form.getByLabel("Date de déblocage").fill("2026-01-15");
  await form.getByLabel("Date de la première échéance").fill("2026-02-28");
  await form.getByRole("button", { name: "Calculer l’échéancier" }).click();
  await expect(form).toBeHidden();

  const schedule = page.getByRole("table", { name: "Échéancier · Crédit Agricole du Maroc" });
  await schedule.getByRole("row").nth(30).scrollIntoViewIfNeeded();
  const heading = schedule.getByRole("columnheader", { name: "Capital restant dû" });
  await expect(heading).toBeInViewport();
  const top = (await heading.boundingBox())!.y;
  expect(top).toBeGreaterThanOrEqual(-1);
  expect(top).toBeLessThan(5); // at the top of the screen, over rows that scrolled past
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("the journal entry gets a wide sheet: its lines are a table of fields", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage des Écritures");
  await scopeRemembered(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/fr/books");
  await page.getByRole("button", { name: "Écriture manuelle" }).click();
  const sheet = page.getByRole("dialog", { name: "Écriture manuelle" });
  await expect(sheet).toBeVisible();
  expect((await sheet.boundingBox())!.width).toBeGreaterThanOrEqual(600);
});
