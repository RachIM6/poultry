import { expect, test, type Page } from "@playwright/test";
import { v7 as uuidv7 } from "uuid";
import { farmDaysAgo, farmWithBatch, login, outboxEmpty, ownerWithFarm, pushAs, query, randomMobile, roleRemembered, scopeRemembered, inviteCode } from "./auth";

const orgOf = `(SELECT m."organizationId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1)`;

// T90 (SPEC-m5 PA1): the owner invites the vet until a day; the vet signs in to the farm, listed with that end day.
test("the owner invites a vet with an end day; the vet signs in and is listed until that day", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage du Vétérinaire");
  const until = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  const phone = randomMobile();
  await page.goto("/fr/settings/members");
  await page.getByRole("button", { name: "Inviter un membre" }).click(); // the invite form is in a sheet
  await page.getByLabel("Numéro de téléphone").fill(phone);
  await expect(page.getByLabel("Accès jusqu’au (facultatif)")).toHaveCount(0); // staff have no end day
  await page.getByLabel("Rôle", { exact: true }).selectOption("vet");
  await page.getByLabel("Accès jusqu’au (facultatif)").fill(until);
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  await expect(page.getByText("Invitation enregistrée.")).toBeVisible();
  // ready for the next invitation: back on « Ouvrier » with no end day (the list showed its first role, « Propriétaire »)
  await expect(page.getByLabel("Rôle", { exact: true })).toHaveValue("worker");
  await expect(page.getByLabel("Accès jusqu’au (facultatif)")).toHaveCount(0);
  const code = await inviteCode(page);
  await expect(page.getByRole("listitem").filter({ hasText: "Vétérinaire" })).toContainText("jusqu’au");

  const vetContext = await browser.newContext({ ...test.info().project.use });
  const vet = await vetContext.newPage();
  const e164 = await login(vet, "fr", phone, code);
  await expect(vet).toHaveURL(/\/fr\/dashboard$/);
  expect(await query<{ role: string; until: string }>(`SELECT m.role::text, m."accessUntil"::text AS until FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`, [e164])).toEqual([
    { role: "vet", until },
  ]);
  await vetContext.close();

  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: phone.replace(/(\d{2})(?=\d)/g, "$1 ") })).toContainText("jusqu’au"); // now a member, "06 12 34 56 78"
});

async function becomes(page: Page, e164: string, role: string) {
  await query(`UPDATE "Membership" SET role = '${role}' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/dashboard");
  await roleRemembered(page, role); // a new role pulls everything again (T25 S5)
  await expect(page.getByRole("link", { name: /^Bâtiment 1/ })).toBeVisible({ timeout: 30_000 }); // the batch, pulled again
}

// SPEC-m5 PA4, PA5, §5: a partner sees the forms their role may use and only the figures their phone receives.
test("the accountant reads money without production figures; the vet records health, not the day", async ({ page }) => {
  test.setTimeout(150_000);
  const e164 = await ownerWithFarm(page, "Élevage des Partenaires");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);
  const medicine = crypto.randomUUID();
  await pushAs(page, [
    { type: "inventory.createStockItem", payload: { id: medicine, farmId: ids.farm, productId: null, kind: "medicine", name: "Amoxicilline", unit: "ml", lot: "AMX-1", expiresOn: "2099-12-31" } },
    { type: "inventory.recordPurchase", payload: { id: crypto.randomUUID(), movementId: uuidv7(), supplierId: ids.supplier, stockItemId: medicine, day: farmDaysAgo(0), quantity: 1000, unitPriceCentimes: "50", paidCentimes: "0", dueOn: null } },
  ]);

  await becomes(page, e164, "accountant");
  await expect(page.getByRole("link", { name: /Saisie du jour/ })).toHaveCount(0); // no daily entry on their phone
  await expect(page.getByRole("heading", { name: "Tâches du jour" })).toHaveCount(0); // no task of theirs, so no empty list
  await expect(page.getByRole("img", { name: /non saisi/ })).toHaveCount(0);
  await page.goto(`/fr/batches#${ids.batch}`);
  await expect(page.getByText("Effectifs, saisies du jour et chiffres d’élevage : non transmis à votre rôle.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Enregistrer la journée" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Rapport de bande" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Registre de suivi sanitaire/ })).toHaveCount(0); // not all of it on their phone
  await page.goto("/fr/more");
  for (const name of [/^Créances des acheteurs/, /^Personnel/]) await expect(page.getByRole("link", { name })).toBeVisible(); // "›" ends each name
  for (const name of ["Stock d’œufs", "Comparer les bandes", "Tâches du jour", "Climat des bâtiments", "Planning des bandes", "Registre des visiteurs"]) {
    await expect(page.getByRole("link", { name })).toHaveCount(0);
  }
  await page.goto("/fr/receivables");
  await expect(page.getByText("Aucun acheteur ne doit d’argent.")).toBeVisible();
  await page.goto("/fr/staff");
  await expect(page.getByRole("heading", { name: "Ouvriers" })).toBeVisible(); // the team, read only
  await expect(page.getByRole("button", { name: "Ajouter un ouvrier" })).toHaveCount(0);
  await page.getByRole("link", { name: "Paie", exact: true }).click(); // the pay is a tab of its own
  await expect(page.getByText("Mois pas encore validé par le propriétaire.")).toBeVisible();
  // T142 (SPEC-m5 PA5, §9.2): the accountant records nothing: no expense, no biosecurity log, no document.
  await page.goto("/fr/expenses");
  await expect(page.getByText("Les dépenses sont réservées au propriétaire et au gérant.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Enregistrer la dépense" })).toHaveCount(0);
  await page.goto("/fr/visitors");
  await expect(page.getByText("Ce registre n’est pas disponible pour votre rôle.")).toBeVisible();
  await page.goto("/fr/documents");
  await expect(page.getByText("Les documents sont réservés au propriétaire et au gérant.")).toBeVisible();

  await becomes(page, e164, "vet");
  await expect(page.getByRole("link", { name: /Saisie du jour/ })).toHaveCount(0); // not the vet's to enter
  await expect(page.getByRole("heading", { name: "Tâches du jour" })).toBeVisible(); // the vaccinations due are the vet's
  await page.goto("/fr/batches");
  await expect(page.getByRole("link", { name: "Voir la bande" })).toBeVisible(); // the card opens the batch, not a day entry
  await expect(page.getByRole("link", { name: "Saisir le jour" })).toHaveCount(0);
  await page.goto(`/fr/batches#${ids.batch}`);
  await expect(page.getByRole("heading", { name: "Traitements" })).toBeVisible();
  await expect(page.getByText(/^Oiseaux présents/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Enregistrer la journée" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enregistrer la pesée" })).toHaveCount(0);

  // T142 (SPEC-m5 PA4, CQ1): the vet records a treatment, with its route and prescription number, from the stock.
  await page.getByRole("button", { name: "Ajouter un traitement" }).click();
  await page.getByLabel("Quantité utilisée (ml)").fill("200");
  await page.getByLabel("Dose prescrite").fill("1 ml par litre d’eau");
  await page.getByLabel("Motif").fill("Colibacillose");
  await page.getByLabel("Prescrit par").fill("Dr Alaoui");
  await page.getByLabel("N° d’ordonnance (facultatif)").fill("ORD-2026-114");
  await page.getByLabel("Mode d’administration (facultatif)").selectOption({ label: "Eau de boisson" });
  await page.getByLabel("Délai d’attente viande (jours)").fill("5");
  await page.getByRole("button", { name: "Enregistrer le traitement" }).click();
  await expect(page.getByText(/^Amoxicilline · du /)).toBeVisible();
  await outboxEmpty(page);
  const treated = async () =>
    await query<{ route: string; prescriptionRef: string; role: string }>(
      `SELECT t.route, t."prescriptionRef", m.role::text AS role FROM "Treatment" t JOIN "Membership" m ON m."userId" = t."recordedBy" AND m."organizationId" = t."organizationId"
       WHERE t."organizationId" = ${orgOf}`,
      [e164],
    );
  await expect.poll(treated).toEqual([{ route: "drinkingWater", prescriptionRef: "ORD-2026-114", role: "vet" }]);
});

// A worker enters the day but never places a batch (flock.manage): "Aujourd'hui" doesn't send them to place one.
test("a worker with no open batch is not offered a placement", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage de l’Ouvrier");
  await scopeRemembered(page);
  await pushAs(page, [{ type: "farm-registry.createFarm", payload: { id: crypto.randomUUID(), name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null } }]);
  await page.reload();
  await expect(page.getByRole("link", { name: "Mettre en place une bande" })).toBeVisible({ timeout: 30_000 });
  await query(`UPDATE "Membership" SET role = 'worker' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.reload();
  await expect(page.getByText("Aucune bande en cours.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Mettre en place une bande" })).toHaveCount(0);
});
