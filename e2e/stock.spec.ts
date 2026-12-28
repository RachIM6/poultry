import { expect, test } from "@playwright/test";
import { controlled, outboxEmpty, ownerWithFarm, query, referenceCached, scopeRemembered } from "./auth";

// T13 acceptance: a purchase made offline increases stock and, after sync, the unpaid part is supplier credit.
test("an offline feed purchase shows in stock and in the supplier's balance, then syncs exactly", async ({ page, context }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage du Stock");
  await scopeRemembered(page);

  // A farm first (online), then the stock screen, so its shell is precached.
  await page.goto("/fr/farms");
  await page.getByRole("button", { name: "Ajouter une ferme" }).click();
  await page.getByLabel("Nom de la ferme").fill("Ferme Stock");
  await page.getByLabel("Région").fill("Casablanca-Settat");
  await page.getByLabel("Province").fill("Settat");
  await page.getByLabel("Commune").fill("Ben Ahmed");
  await page.getByRole("dialog").getByRole("button", { name: "Enregistrer" }).click();
  // Leaving the page before the local write commits would abort it (flaky in CI).
  await expect(page.getByRole("status").filter({ hasText: "Enregistré sur ce téléphone." })).toBeVisible();
  await page.goto("/fr/stock");
  await controlled(page);
  await expect(page.getByText("Aucun article dans cette ferme.")).toBeVisible();
  await referenceCached(page); // the catalogue list below needs it, and it can't come once offline

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  await page.getByRole("button", { name: "Ajouter un article" }).click();
  await expect(page.getByLabel("Type", { exact: true }).locator("option", { hasText: "Désinfectant" })).toHaveCount(1); // T143
  await page.getByLabel("Produit du catalogue (facultatif)").selectOption({ label: "Aliment démarrage" });
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click(); // in the sheet
  await expect(page.getByText("En stock : 0 kg")).toBeVisible();

  await page.getByRole("button", { name: "Enregistrer un achat" }).click();
  await page.getByLabel("Nom du nouveau fournisseur").fill("Alf Sahel");
  await page.getByLabel("Quantité (kg)").fill("2000");
  await page.getByLabel("Prix par kg (DH)").fill("4,50");
  await expect(page.getByText(/Montant : 9.000,00.DH/)).toBeVisible();
  await page.getByLabel("Payé maintenant (DH)").fill("3000");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click(); // not the header's "Enregistrer un achat"
  await expect(page.getByText(/En stock : 2.000.kg/)).toBeVisible();
  await expect(page.getByText(/Valeur : 9.000,00.DH/)).toBeVisible(); // T14: weighted average cost

  await page.getByRole("button", { name: /^Définir le seuil d’alerte/ }).click(); // the row's "Définir", no button per row (A4)
  await page.getByLabel("Seuil d’alerte (kg)").fill("2500");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click(); // not "Enregistrer un achat"
  await expect(page.getByText("Stock bas")).toBeVisible(); // 2 000 kg < 2 500 kg
  const tabs = page.getByRole("navigation", { name: "Stock", exact: true });
  await tabs.getByRole("link", { name: "Fournisseurs" }).click(); // ?tab=suppliers, the same precached shell
  await expect(page.getByText(/Reste dû : 6.000,00.DH/)).toBeVisible();

  const reload = await page.reload();
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(page.getByText(/Reste dû : 6.000,00.DH/)).toBeVisible();
  await tabs.getByRole("link", { name: "Articles" }).click();
  await expect(page.getByText(/En stock : 2.000.kg/)).toBeVisible();

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const purchase = async () =>
    (
      await query<{ amount: string; paid: string; quantity: number }>(
        `SELECT p."amountCentimes"::text AS amount, p."paidCentimes"::text AS paid, p.quantity FROM "Purchase" p
         JOIN "Membership" m ON m."organizationId" = p."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
        [e164],
      )
    )[0] ?? null;
  await expect.poll(purchase).toEqual({ amount: "900000", paid: "300000", quantity: 2_000_000 });
  // The threshold is its own write, which may reach the server after the purchase: wait for it too.
  const threshold = async () =>
    (
      await query<{ threshold: number | null }>(
        `SELECT s."lowStockThreshold" AS threshold FROM "StockItem" s JOIN "Membership" m ON m."organizationId" = s."organizationId"
         JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
        [e164],
      )
    )[0]?.threshold;
  await expect.poll(threshold).toBe(2_500_000);

  // T143, SPEC-finance FN6: a disinfectant is its own kind (bought on 612123), chosen in Arabic too, with no lot asked
  await page.goto("/ar/stock");
  await page.getByRole("button", { name: "إضافة مادة" }).click();
  await page.getByLabel("النوع", { exact: true }).selectOption({ label: "مادة التعقيم" });
  await page.getByLabel("الاسم", { exact: true }).fill("Désinfectant bâtiment");
  await page.getByRole("button", { name: "حفظ", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden(); // saved: the sheet closes
  await outboxEmpty(page);
  const disinfectant = async () =>
    (
      await query<{ kind: string; lot: string | null }>(
        `SELECT s.kind, s.lot FROM "StockItem" s JOIN "Membership" m ON m."organizationId" = s."organizationId"
         JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1 AND s.name = 'Désinfectant bâtiment'`,
        [e164],
      )
    )[0] ?? null;
  await expect.poll(disinfectant).toEqual({ kind: "disinfectant", lot: null });
});
