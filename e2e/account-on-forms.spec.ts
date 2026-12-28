import { expect, test } from "@playwright/test";
import { batchTab, controlled, farmDaysAgo, outboxEmpty, ownerWithFarm, pushAs, referenceCached, scopeRemembered } from "./auth";

// SPEC-finance §9 "Cash box or bank account on the forms" (T132, browser part, on the phone-sized project): with a
// second bank account, the sale and purchase forms offer it, preselecting "Par défaut"; the money lands on the account
// chosen in /treasury's balances. One cash box: no field. Rules: src/modules/finance/account-on-forms.int.test.ts.
test("a sale and a purchase paid by transfer go on the second bank account chosen on their forms", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage des Comptes");
  await scopeRemembered(page);
  const id = () => crypto.randomUUID();
  const ids = { farm: id(), house: id(), supplier: id(), feed: id(), batch: id(), buyer: id(), box: id(), bankA: id(), bankB: id() };
  await pushAs(page, [
    { type: "farm-registry.createFarm", payload: { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null } },
    { type: "farm-registry.createHouse", payload: { id: ids.house, farmId: ids.farm, name: "Bâtiment 1", areaM2: 1200, capacity: 12000, type: "closed" } },
    { type: "finance.createTreasuryAccount", payload: { id: ids.box, kind: "cash", name: "Caisse ferme" } },
    { type: "finance.createTreasuryAccount", payload: { id: ids.bankA, kind: "bank", name: "Banque A" } },
    { type: "finance.createTreasuryAccount", payload: { id: ids.bankB, kind: "bank", name: "Banque B" } }, // the second bank account
    { type: "inventory.createSupplier", payload: { id: ids.supplier, name: "Alf", phone: null } },
    { type: "inventory.createStockItem", payload: { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Démarrage", unit: "kg", lot: null, expiresOn: null } },
    { type: "flock.placeBatch", payload: { id: ids.batch, houseId: ids.house, strainId: "ross-308", placedOn: farmDaysAgo(40), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null } },
    { type: "sales.createBuyer", payload: { id: ids.buyer, name: "Hamid", phone: null, type: "trader" } },
  ]);

  // The sale: 100 birds, 200 kg at 15 DH, 3 000 DH received by transfer on Banque B.
  await page.goto(`/fr/batches#${ids.batch}`);
  await controlled(page);
  await referenceCached(page);
  await batchTab(page, "Ventes");
  await page.getByRole("button", { name: "Nouvelle vente" }).click();
  await expect(page.getByLabel("Banque", { exact: true })).toHaveCount(0); // cash, one cash box: no field
  await page.getByLabel("Mode de paiement").selectOption({ label: "Virement" });
  const bank = page.getByLabel("Banque", { exact: true });
  await expect(bank.locator("option:checked")).toHaveText("Par défaut");
  await expect(bank.getByRole("option")).toHaveText(["Par défaut", "Banque A", "Banque B"]);
  await bank.selectOption({ label: "Banque B" });
  await page.getByLabel("Nombre d’oiseaux").fill("100");
  await page.getByLabel("Poids à la ferme (kg)").fill("200");
  await page.getByLabel("Prix au kg (DH)").fill("15");
  await page.getByLabel("Montant reçu maintenant (DH)").fill("3000");
  await page.getByRole("button", { name: "Enregistrer la vente" }).click();
  await expect(page.getByRole("list", { name: "Ventes" }).getByRole("listitem")).toHaveCount(1);

  // The purchase: 200 kg of feed at 4,50, 900 DH paid now by transfer from Banque B.
  await page.goto("/fr/stock");
  await controlled(page);
  await page.getByRole("button", { name: "Enregistrer un achat" }).click();
  await page.getByLabel("Payé par").selectOption({ label: "Virement" });
  await page.getByLabel("Banque", { exact: true }).selectOption({ label: "Banque B" });
  await page.getByLabel("Quantité (kg)").fill("200");
  await page.getByLabel("Prix par kg (DH)").fill("4,50");
  await page.getByLabel("Payé maintenant (DH)").fill("900");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText(/En stock : 200.kg/)).toBeVisible();
  await outboxEmpty(page);

  await page.goto("/fr/treasury");
  const balances = page.getByRole("list", { name: "Soldes" }).getByRole("listitem");
  await expect(balances.filter({ hasText: "Banque B" })).toContainText(/2.100,00\sDH/); // 3 000 in, 900 out
  await expect(balances.filter({ hasText: "Banque A" })).toContainText(/0,00\sDH/);
  await expect(page.getByText("Non affecté à un compte")).toHaveCount(0);

  // Arabic: the same field, its name and its "Par défaut".
  await page.goto("/ar/stock");
  await controlled(page);
  await page.getByRole("button", { name: "تسجيل شراء" }).click();
  await page.locator("select[name=paidMethod]").selectOption("transfer");
  const bankAr = page.getByLabel("بنك", { exact: true });
  await expect(bankAr.locator("option:checked")).toHaveText("افتراضي");
});
