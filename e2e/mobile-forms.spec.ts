import { expect, test } from "@playwright/test";
import { farmWithBatch, ownerWithFarm, scopeRemembered } from "./auth";

// Mobile review: forms on a phone. An Arabic keyboard's digits are numbers.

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
