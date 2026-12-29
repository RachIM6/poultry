import { expect, test } from "@playwright/test";
import { farmDaysAgo, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";

// T37 (FN17): from 90 % of the exemption threshold, the dashboard warns and the tracker shows the year.
test("the dashboard warns from 90 % of the 5 M DH threshold, and the tracker shows the year", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage du Seuil");
  await scopeRemembered(page);
  const id = () => crypto.randomUUID();
  const [farm, house, batch, buyer] = [id(), id(), id(), id()];
  const year = farmDaysAgo(0).slice(0, 4);
  await pushAs(page, [
    { type: "farm-registry.createFarm", payload: { id: farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null } },
    { type: "farm-registry.createHouse", payload: { id: house, farmId: farm, name: "B1", areaM2: 1000, capacity: 10000, type: "closed" } },
    { type: "flock.placeBatch", payload: { id: batch, houseId: house, strainId: "ross-308", placedOn: `${year}-01-02`, chicksPlaced: 10000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "0", dayOldWeightGrams: null } },
    { type: "sales.createBuyer", payload: { id: buyer, name: "Hamid", phone: null, type: "trader" } },
    // 306 666 kg × 15,00 = 4 599 990,00 DH this year: 91 % of 5 000 000
    { type: "sales.recordSale", payload: { id: id(), batchId: batch, buyerId: buyer, day: `${year}-01-03`, birds: 1000, farmWeightGrams: 306_666_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "credit", paidCentimes: "0", instrument: null } },
  ]);
  const posted = async () =>
    (await query<{ n: number }>(`SELECT count(*)::int AS n FROM "JournalEntry" j JOIN "Membership" m ON m."organizationId" = j."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1 AND j.journal = 'VT'`, [e164]))[0].n;
  await expect.poll(posted).toBe(1);

  await page.goto("/fr/dashboard");
  await expect(page.getByRole("alert").filter({ hasText: "Vos ventes agricoles atteignent 91 % du seuil d’exonération." })).toBeVisible();
  await page.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: the "Plus" tab
  await page.getByRole("link", { name: "Résultats et budget" }).click();
  // tasks/plan-ui-cleanup.md §3: the « Seuil d’exonération » tab of « Résultats et budget »
  await page.getByRole("navigation", { name: "Résultats et budget" }).getByRole("link", { name: "Seuil d’exonération" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Résultats et budget");
  await expect(page.getByRole("navigation", { name: "Résultats et budget" }).getByRole("link", { name: "Seuil d’exonération" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first()).toHaveText(/^Seuil d’exonération : 5.000.000,00\sDH$/);
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "91");
  await expect(page.getByText(/^4.599.990,00\sDH · 91 %$/)).toBeVisible();
  await expect(page.getByText("Statut de l’exercice, sur les ventes réalisées : exonéré.")).toBeVisible();

  // T145 (FN17, §9 FQ32): a budget linked to the open batch plans 400 000 kg at 15,00 DH = 6 000 000,00 DH, of which the
  // batch has sold 4 599 990,00: the rest is planned, 120 % with the booked sales, « dépassement prévu » (FQ32),
  // the status still on the realised sales. Rules: finance/threshold-budget.int.test.ts.
  await page.goto("/fr/budget");
  await page.getByLabel("Bande en cours prévue par ce budget").selectOption({ index: 1 });
  await expect(page.getByLabel("Date de mise en place prévue")).toHaveCount(0); // a placed batch has its own day
  for (const [label, value] of [["Poussins", "10000"], ["Prix du poussin (DH)", "5,50"], ["Aliment (kg)", "30000"], ["Prix de l’aliment (DH/kg)", "4,60"], ["Autres coûts (DH)", "0"], ["Kg vendus prévus", "400000"], ["Prix de vente (DH/kg)", "15"]]) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByLabel("Nom du budget").fill("Bande en cours");
  await page.getByRole("button", { name: "Enregistrer le budget" }).click();
  await expect(page.getByRole("table", { name: "Budgets enregistrés" }).locator(":scope > tbody")).toHaveCount(1);
  const linked = async () => await query<{ linked: string }>(`SELECT b."batchId"::text AS linked FROM "Budget" b JOIN "Membership" m ON m."organizationId" = b."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`, [e164]);
  await expect.poll(linked).toEqual([{ linked: batch }]);
  const overPlanned = "Dépassement prévu : avec les ventes prévues, vos ventes agricoles atteindraient 120 % du seuil d’exonération.";
  await page.goto("/fr/threshold");
  await expect(page.getByRole("alert").filter({ hasText: "Dépassement" })).toHaveText(overPlanned);
  await expect(page.getByText(/^6.000.000,00\sDH · 120 %$/)).toBeVisible();
  await expect(page.getByText("Les budgets sans date de mise en place ou sans jour de vente prévus sont comptés en entier.")).toBeVisible();
  await expect(page.getByText("Statut de l’exercice, sur les ventes réalisées : exonéré.")).toBeVisible();
  await page.goto("/fr/dashboard");
  await expect(page.getByRole("alert").filter({ hasText: "Dépassement" })).toHaveText(overPlanned);

  // Sold past the threshold: « dépassement » on the realised sales, and the year taxable.
  await pushAs(page, [
    { type: "sales.recordSale", payload: { id: id(), batchId: batch, buyerId: buyer, day: `${year}-01-04`, birds: 100, farmWeightGrams: 30_000_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "credit", paidCentimes: "0", instrument: null } },
  ]);
  await expect.poll(posted).toBe(2);
  await page.goto("/fr/threshold");
  await expect(page.getByRole("alert").filter({ hasText: "Dépassement" })).toHaveText("Dépassement : vos ventes agricoles réalisées atteignent le seuil d’exonération.");
  await expect(page.getByText(/^Statut de l’exercice, sur les ventes réalisées : imposable, elles atteignent le seuil\. L’exonération peut revenir au plus tôt pour l’exercice qui commence le 1 janvier \d{4}, après trois exercices consécutifs sous le seuil\.$/)).toBeVisible();
});
