import { expect, test } from "@playwright/test";
import { farmWithBatch, ownerWithFarm, scopeRemembered } from "./auth";

// Mobile review: forms on a phone. A sheet doesn't open the keyboard over its own Save button; a typed sheet asks before
// Escape (Android's back) throws it away; an Arabic keyboard's digits are numbers. The sheet is the e2e-only /ui-kit's.
const typing = () => document.activeElement?.matches("input, textarea") ?? false;

test("a sheet on a touch screen focuses its heading, not a field: no keyboard over the sheet", async ({ page }) => {
  await page.goto("/fr/ui-kit");
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true); // the phone project
  await page.getByRole("button", { name: "Ajouter une ligne" }).click();
  const sheet = page.getByRole("dialog", { name: "Nouvelle ligne" });
  await expect(sheet.getByRole("heading", { name: "Nouvelle ligne" })).toBeFocused();
  expect(await page.evaluate(typing)).toBe(false);
});

test.describe("with a mouse", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1280, height: 800 } });
  test("a sheet focuses its first field", async ({ page }) => {
    await page.goto("/fr/ui-kit");
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await expect(page.getByRole("dialog", { name: "Nouvelle ligne" }).getByLabel("Libellé")).toBeFocused();
  });
});

test("Escape on a typed sheet asks first; on an untouched one it closes", async ({ page }) => {
  await page.goto("/fr/ui-kit");
  const opener = page.getByRole("button", { name: "Ajouter une ligne" });
  const sheet = page.getByRole("dialog", { name: "Nouvelle ligne" });
  const ask = sheet.getByRole("alert");

  await opener.click();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0); // nothing typed: closes as before
  await expect(opener).toBeFocused();

  await opener.click();
  await sheet.getByLabel("Libellé").pressSequentially("Poussins");
  await page.keyboard.press("Escape");
  await expect(ask).toHaveText(/Abandonner les modifications \?/);
  await expect(sheet.getByLabel("Libellé")).toHaveValue("Poussins"); // still open, still typed
  await ask.getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(ask).toHaveCount(0);
  await expect(sheet.getByLabel("Libellé")).toHaveValue("Poussins");

  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Abandonner" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();

  await opener.click(); // opens afresh: no question left over
  await expect(sheet.getByLabel("Libellé")).toHaveValue("");
  await expect(ask).toHaveCount(0);
});

test("digits typed on an Arabic keyboard are saved as numbers", async ({ page }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage des Chiffres");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await page.goto("/ar/batches");
  await page.getByRole("link", { name: "تسجيل اليوم" }).click();
  const dead = page.getByLabel("النافق", { exact: true });
  await dead.pressSequentially("١٢");
  await expect(dead).toHaveValue("12");
  await page.getByLabel("العلف", { exact: true }).selectOption({ label: "بدون علف هذا اليوم" });
  await page.getByRole("button", { name: "حفظ اليوم" }).click();
  await expect(page.getByText(/الطيور الموجودة: 988/)).toBeVisible(); // 1 000 placed − 12
});
