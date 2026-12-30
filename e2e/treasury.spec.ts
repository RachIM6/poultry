import { expect, test } from "@playwright/test";
import { v7 as uuidv7 } from "uuid";
import { farmDaysAgo, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";
import { orgOf } from "./screens";

// SPEC-finance §9 "Default cash box and bank account" (browser part): a sale paid in cash and a purchase paid by
// transfer name no account; they land on the farm's cash box and bank account, so /treasury shows a balance per account
// and no "non affecté" line. With a second bank account the owner picks the default. Rules: treasury-defaults.int.test.ts.
test("cash and bank paid with no account named go on the default cash box and bank account", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage de la Trésorerie");
  await scopeRemembered(page);
  const id = () => crypto.randomUUID();
  const ids = { farm: id(), house: id(), supplier: id(), feed: id(), batch: id(), buyer: id(), box: id(), bankA: id(), bankB: id() };
  const bankPurchase = (paid: string) => ({
    type: "inventory.recordPurchase",
    payload: { id: id(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: ids.feed, day: farmDaysAgo(1), quantity: Number(paid) * 1000 / 450, unitPriceCentimes: "450", paidCentimes: paid, paidMethod: "transfer", dueOn: null },
  });
  await pushAs(page, [
    { type: "farm-registry.createFarm", payload: { id: ids.farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null } },
    { type: "farm-registry.createHouse", payload: { id: ids.house, farmId: ids.farm, name: "Bâtiment 1", areaM2: 1200, capacity: 12000, type: "closed" } },
    { type: "finance.createTreasuryAccount", payload: { id: ids.box, kind: "cash", name: "Caisse ferme" } },
    { type: "finance.createTreasuryAccount", payload: { id: ids.bankA, kind: "bank", name: "Banque A" } },
    { type: "inventory.createSupplier", payload: { id: ids.supplier, name: "Alf", phone: null } },
    { type: "inventory.createStockItem", payload: { id: ids.feed, farmId: ids.farm, productId: null, kind: "feed", name: "Démarrage", unit: "kg", lot: null, expiresOn: null } },
    bankPurchase("450000"), // 1 000 kg at 4,50, paid by transfer
    { type: "flock.placeBatch", payload: { id: ids.batch, houseId: ids.house, strainId: "ross-308", placedOn: farmDaysAgo(40), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null } },
    { type: "sales.createBuyer", payload: { id: ids.buyer, name: "Hamid", phone: null, type: "trader" } },
    { type: "sales.recordSale", payload: { id: id(), batchId: ids.batch, buyerId: ids.buyer, day: farmDaysAgo(0), birds: 100, farmWeightGrams: 200_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "cash", paidCentimes: "300000", instrument: null } },
  ]);

  await page.goto("/fr/treasury");
  const balances = page.getByRole("list", { name: "Soldes" }).getByRole("listitem");
  await expect(balances).toHaveText([/^Banque · Banque A\s*−4.500,00\sDH$/, /^Caisse · Caisse ferme\s*3.000,00\sDH$/, /^Total disponible\s*−1.500,00\sDH$/]);
  await expect(page.getByText("Non affecté à un compte")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Mettre par défaut/ })).toHaveCount(0); // one of each: nothing to pick

  // A second bank account: the first stays the default until the owner picks the other.
  await pushAs(page, [{ type: "finance.createTreasuryAccount", payload: { id: ids.bankB, kind: "bank", name: "Banque B" } }]);
  await page.reload();
  await expect(balances.filter({ hasText: "Banque A" })).toContainText("(Par défaut)");
  await balances.filter({ hasText: "Banque B" }).getByRole("button", { name: "Mettre par défaut : Banque B" }).click();
  await expect(balances.filter({ hasText: "Banque B" })).toContainText("(Par défaut)");
  await expect(balances.filter({ hasText: "Banque A" }).getByRole("button", { name: "Mettre par défaut : Banque A" })).toBeVisible();

  await pushAs(page, [bankPurchase("90000")]); // 200 kg at 4,50
  await page.reload();
  await expect(balances.filter({ hasText: "Banque B" })).toContainText(/−900,00\sDH/);
  await expect(balances.filter({ hasText: "Banque A" })).toContainText(/−4.500,00\sDH/);
  await expect(page.getByText("Non affecté à un compte")).toHaveCount(0);
});

// tasks/plan-ui-cleanup.md §2.7, §2.9: a credit expense is one row of « À payer »; its « Payer » opens the pay form in a
// sheet (first field focused, Escape closes it, the focus back on « Payer »), the amount prefilled with what is owed.
// Saved, the sheet closes and the page says so. « Apport ou retrait » opens in a sheet too.
test("« Payer » and « Apport ou retrait » open their forms in a sheet", async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage des Dettes");
  await scopeRemembered(page);
  const box = crypto.randomUUID();
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: box, kind: "cash", name: "Caisse ferme" } },
    { type: "finance.recordExpense", payload: { id: crypto.randomUUID(), day: farmDaysAgo(3), category: "vet_fees", amountCentimes: "80000", paidFrom: "credit", treasuryId: null, note: "Visite", batchId: null, serviceMonth: null } },
  ]);

  await page.goto("/fr/treasury");
  const owed = page.getByRole("table", { name: "À payer" }).getByRole("row").filter({ hasText: "Visite" });
  await expect(owed).toContainText(/800,00\sDH/);
  const pay = owed.getByRole("button", { name: /^Payer : Honoraires du vétérinaire/ });
  await pay.click();
  const sheet = page.getByRole("dialog", { name: /^Payer : Honoraires du vétérinaire/ });
  await expect(sheet.getByRole("heading", { name: /^Payer : Honoraires du vétérinaire/ })).toBeFocused(); // a phone: no keyboard at once
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(pay).toBeFocused();

  await pay.click();
  await expect(sheet.getByLabel("Montant payé")).toHaveValue("800,00");
  await sheet.getByRole("combobox", { name: /^Paiement/ }).selectOption({ label: "Espèces" });
  await sheet.getByLabel("Caisse ou compte bancaire (facultatif)").selectOption({ label: "Caisse ferme" });
  await sheet.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByRole("status")).toHaveText("Paiement enregistré.");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "À payer" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Soldes" }).getByRole("listitem").filter({ hasText: "Caisse ferme" })).toContainText(/−800,00\sDH/);

  await page.getByRole("button", { name: "Apport ou retrait" }).click();
  const apport = page.getByRole("dialog", { name: "Apport ou retrait de l’exploitant" });
  await apport.getByLabel("Montant (DH)").fill("1000");
  await apport.getByRole("combobox", { name: /^Caisse ou compte bancaire/ }).selectOption({ label: "Caisse · Caisse ferme" });
  await apport.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status")).toHaveText("Opération enregistrée.");
  await expect(page.getByRole("list", { name: "Soldes" }).getByRole("listitem").filter({ hasText: "Caisse ferme" })).toContainText(/200,00\sDH/);

  // T142 (SPEC-finance §9 "Placement debts"): the chicks still owed to the hatchery are a row of « À payer », paid in
  // part. A transfer drawn on a cash box is refused by the server, and the sheet says why. Rules: placement-debts.int.test.ts.
  const [farm, house] = [crypto.randomUUID(), crypto.randomUUID()];
  await pushAs(page, [
    { type: "farm-registry.createFarm", payload: { id: farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null } },
    { type: "farm-registry.createHouse", payload: { id: house, farmId: farm, name: "Bâtiment 1", areaM2: 1200, capacity: 12000, type: "closed" } },
    { type: "flock.placeBatch", payload: { id: crypto.randomUUID(), houseId: house, strainId: "ross-308", placedOn: farmDaysAgo(2), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "Couvoir Atlas", deliveryNote: "BL", chickUnitPriceCentimes: "450", dayOldWeightGrams: null } },
  ]);
  await page.reload();
  const chicks = page.getByRole("table", { name: "À payer" }).getByRole("row").filter({ hasText: "Couvoir Atlas" });
  await expect(chicks).toContainText(/4.500,00\sDH/);
  await chicks.getByRole("button", { name: "Payer : Couvoir Atlas" }).click();
  const paySheet = page.getByRole("dialog", { name: "Payer : Couvoir Atlas" });
  await paySheet.getByLabel("Montant payé").fill("1500");
  await paySheet.getByRole("combobox", { name: /^Paiement/ }).selectOption({ label: "Virement" });
  await paySheet.getByLabel("Caisse ou compte bancaire (facultatif)").selectOption({ label: "Caisse ferme" });
  await paySheet.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(paySheet.getByRole("alert")).toHaveText("Choisissez un compte bancaire pour un paiement par banque (virement, chèque), une caisse pour un paiement en espèces.");
  // T144: refused, the sheet keeps what was typed; only the wrong field is changed
  await expect(paySheet.getByLabel("Montant payé")).toHaveValue("1500");
  await expect(paySheet.getByRole("combobox", { name: /^Paiement/ })).toHaveValue("transfer");
  await expect(paySheet.getByLabel("Caisse ou compte bancaire (facultatif)").locator("option:checked")).toHaveText("Caisse ferme");
  await paySheet.getByRole("combobox", { name: /^Paiement/ }).selectOption({ label: "Espèces" });
  await paySheet.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByRole("status")).toHaveText("Paiement enregistré.");
  await expect(chicks).toContainText(/3.000,00\sDH/);
  await expect(page.getByRole("list", { name: "Soldes" }).getByRole("listitem").filter({ hasText: "Caisse ferme" })).toContainText(/−1.300,00\sDH/);
  await page.goto("/ar/treasury");
  await expect(page.getByRole("table", { name: "للأداء" }).getByRole("row").filter({ hasText: "Couvoir Atlas" })).toContainText(/3.000,00/);
});

// T137 (SPEC-finance FN6): the owner takes cash to the bank with « Virement entre comptes », in a sheet; both balances
// move and the transfer is listed. The accountant reads the list without the form (SPEC-m5 PA5); a worker gets nothing.
// Rules: finance/treasury.int.test.ts "records a transfer from /treasury's form…".
test("the owner records a transfer between two accounts; the accountant only reads it", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Virements");
  await scopeRemembered(page);
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: crypto.randomUUID(), kind: "cash", name: "Caisse ferme" } },
    { type: "finance.createTreasuryAccount", payload: { id: crypto.randomUUID(), kind: "bank", name: "Banque Populaire" } },
  ]);

  await page.goto("/fr/treasury");
  const transfers = page.getByRole("table", { name: "Virements récents" });
  await expect(transfers).toHaveCount(0); // none yet: no list
  await page.getByRole("button", { name: "Virement entre comptes" }).click();
  const sheet = page.getByRole("dialog", { name: "Virement entre comptes" });
  const from = sheet.getByRole("combobox", { name: /^Depuis/ });
  const to = sheet.getByRole("combobox", { name: /^Vers/ });
  // T148: one account on both sides is refused with what is wrong, and the form keeps what was chosen (T147).
  await from.selectOption({ label: "Caisse · Caisse ferme" });
  await to.selectOption({ label: "Caisse · Caisse ferme" });
  await sheet.getByLabel("Montant (DH)").fill("1 500");
  await sheet.getByRole("button", { name: "Enregistrer le virement" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Choisissez deux comptes différents : un virement va d’un compte vers un autre.");
  await expect(from.locator("option:checked")).toHaveText("Caisse · Caisse ferme");
  await expect(to.locator("option:checked")).toHaveText("Caisse · Caisse ferme");
  await expect(sheet.getByLabel("Montant (DH)")).toHaveValue("1 500");
  await to.selectOption({ label: "Banque · Banque Populaire" });
  await sheet.getByRole("button", { name: "Enregistrer le virement" }).click();
  await expect(page.getByRole("status")).toHaveText("Virement enregistré.");
  await expect(sheet).toHaveCount(0);
  const balances = page.getByRole("list", { name: "Soldes" }).getByRole("listitem");
  await expect(balances).toHaveText([/^Banque · Banque Populaire\s*1.500,00\sDH$/, /^Caisse · Caisse ferme\s*−1.500,00\sDH$/, /^Total disponible\s*0,00\sDH$/]);
  const row = transfers.getByRole("row").nth(1);
  await expect(row).toContainText("Caisse ferme");
  await expect(row).toContainText("Banque Populaire");
  await expect(row).toContainText(/1.500,00\sDH/);

  await page.goto("/ar/treasury");
  await expect(page.getByRole("button", { name: "تحويل بين الحسابات" })).toBeVisible();
  await expect(page.getByRole("table", { name: "آخر التحويلات" })).toBeVisible();

  await query(`UPDATE "Membership" SET role = 'accountant' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/treasury");
  await expect(transfers.getByRole("row").nth(1)).toContainText("Banque Populaire");
  await expect(page.getByRole("button", { name: "Virement entre comptes" })).toHaveCount(0);
  await query(`UPDATE "Membership" SET role = 'worker' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.reload();
  await expect(page.getByText("La trésorerie est réservée au propriétaire, au gérant et au comptable.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Virement entre comptes" })).toHaveCount(0);
});
