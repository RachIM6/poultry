import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, inviteCode, login, outboxEmpty, ownerWithFarm, pushAs, randomMobile, scopeRemembered } from "./auth";

// SPEC-m2-compliance BS7, SPEC-finance §9 "Manure sold (T135)", browser part: the owner sells manure with what was
// received by transfer on the second bank account and sees it in /treasury; a worker records a sale with no amount field
// at all (SPEC I5). Rules and postings: src/modules/finance/manure-sale.int.test.ts.
test("the owner records manure sold with its money, on /treasury; a worker never sees an amount field", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await ownerWithFarm(page, "Élevage du Fumier");
  await scopeRemembered(page);
  await farmWithBatch(page, "ross-308", farmDaysAgo(20));
  const id = () => crypto.randomUUID();
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: id(), kind: "cash", name: "Caisse ferme" } },
    { type: "finance.createTreasuryAccount", payload: { id: id(), kind: "bank", name: "Banque A" } },
    { type: "finance.createTreasuryAccount", payload: { id: id(), kind: "bank", name: "Banque B" } },
  ]);

  // 5 000 kg sold to a neighbour, 1 500 DH received by transfer on Banque B
  await page.goto("/fr/disposal?tab=manure");
  await controlled(page);
  await page.getByLabel("Quantité (kg)").fill("5000");
  await expect(page.getByLabel("Montant reçu (DH, facultatif)")).toHaveCount(0); // stored: no money
  await page.getByLabel("Destination").selectOption({ label: "Vendu" });
  await page.getByLabel("Destinataire (facultatif)").fill("Ferme Ouled Said");
  await page.getByLabel("Montant reçu (DH, facultatif)").fill("1500");
  await expect(page.getByLabel("Banque", { exact: true })).toHaveCount(0); // cash, one cash box: no field
  await page.getByLabel("Mode de paiement").selectOption({ label: "Virement" });
  await page.getByLabel("Banque", { exact: true }).selectOption({ label: "Banque B" });
  await page.getByRole("button", { name: "Enregistrer la sortie de fumier" }).click();
  const manure = page.getByRole("list", { name: "Dernières sorties de fumier" }).getByRole("listitem");
  await expect(manure).toHaveText([/5\s000 kg, Vendu · Ferme Ouled Said · 1\s500,00\sDH/]);
  await outboxEmpty(page);

  await page.goto("/fr/treasury");
  const balances = page.getByRole("list", { name: "Soldes" }).getByRole("listitem");
  await expect(balances.filter({ hasText: "Banque B" })).toContainText(/1.500,00\sDH/);
  await expect(balances.filter({ hasText: "Banque A" })).toContainText(/0,00\sDH/);

  // Arabic: the amount field of a sale
  await page.goto("/ar/disposal?tab=manure");
  await controlled(page);
  await page.locator("select").filter({ has: page.locator("option[value=sold]") }).selectOption("sold");
  await expect(page.getByLabel("المبلغ المقبوض (درهم، اختياري)")).toBeVisible();

  // A worker records a sale: no amount field, no amount shown
  const phone = randomMobile();
  await page.goto("/fr/settings/members");
  await page.getByRole("button", { name: "Inviter un membre" }).click();
  await page.getByLabel("Numéro de téléphone").fill(phone);
  await page.getByLabel("Rôle", { exact: true }).selectOption("worker");
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  await expect(page.getByText("Invitation enregistrée.")).toBeVisible();
  const code = await inviteCode(page);
  const workerContext = await browser.newContext({ ...test.info().project.use });
  const worker = await workerContext.newPage();
  await login(worker, "fr", phone, code);
  await scopeRemembered(worker);
  await worker.goto("/fr/disposal?tab=manure");
  await controlled(worker);
  const workerList = worker.getByRole("list", { name: "Dernières sorties de fumier" }).getByRole("listitem");
  await expect(workerList).toHaveText([/5\s000 kg, Vendu · Ferme Ouled Said/]);
  await expect(workerList).not.toContainText("DH"); // the owner's sale, without its money
  await worker.getByLabel("Quantité (kg)").fill("3000");
  await worker.getByLabel("Destination").selectOption({ label: "Vendu" });
  await expect(worker.getByLabel("Montant reçu (DH, facultatif)")).toHaveCount(0);
  await expect(worker.getByLabel("Mode de paiement")).toHaveCount(0);
  await worker.getByRole("button", { name: "Enregistrer la sortie de fumier" }).click();
  await expect(workerList).toHaveCount(2);
  await expect(workerList.filter({ hasText: /3\s000 kg, Vendu/ })).not.toContainText("DH");
  await workerContext.close();
});
