import { expect, test } from "@playwright/test";
import { ownerWithFarm, query } from "./auth";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const orgOf = `(SELECT m."organizationId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1)`;

// T102 (SPEC-finance FC1): the owner registers §7.1 A's generator on "Immobilisations", reads its schedule by year,
// finds the acquisition in the journal, then disposes of it. The postings, roles and isolation in detail:
// src/modules/finance/assets.int.test.ts; the schedule: finance/domain/assets.test.ts.
test("the owner registers an asset, reads its schedule by year and disposes of it; the accountant reads, a worker can't", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Immobilisations");
  await page.goto("/fr/dashboard");
  await page.getByRole("link", { name: "Plus", exact: true }).click(); // FCX2: "Plus" › Argent
  await page.getByRole("link", { name: "Immobilisations" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Immobilisations");
  await expect(page.getByText("Aucune immobilisation.")).toBeVisible();

  // An individual farmer keeps the receipts-and-expenses book: an asset's payment shows there as a dépense (FQ27).
  await expect(page.getByText(/^Livre des recettes et dépenses : le paiement d’une immobilisation y figure en dépense/)).toBeVisible();

  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.reload();
  await expect(page.getByText(/^Livre des recettes et dépenses : le paiement/)).toHaveCount(0);
  await page.getByRole("button", { name: "Ajouter une immobilisation" }).click(); // a sheet (tasks/plan-ui-cleanup.md §2.7)
  const form = page.getByRole("dialog", { name: "Ajouter une immobilisation" });
  await form.getByLabel("Désignation").fill("Groupe électrogène");
  await form.getByLabel("Catégorie").selectOption("land");
  await expect(form.getByLabel("Durée d’utilisation, en mois")).toHaveCount(0); // land: no life
  await form.getByLabel("Catégorie").selectOption("equipment");
  await expect(form.getByLabel("Durée d’utilisation, en mois")).toHaveValue(""); // never prefilled
  await form.getByLabel("Date d’acquisition").fill("2026-09-18");
  await form.getByLabel("Date de mise en service").fill("2026-09-18");
  await form.getByLabel("Coût d’acquisition (montant de la facture, TVA comprise)").fill("47 350");
  await form.getByLabel("Durée d’utilisation, en mois").fill("1300"); // over 100 years: said, not « Vérifiez les champs »
  await form.getByLabel("Paiement").selectOption("cash");
  await form.getByRole("button", { name: "Enregistrer l’immobilisation" }).click();
  await expect(form.getByRole("alert")).toHaveText("La durée d’utilisation va de 1 à 1 200 mois.");
  await form.getByLabel("Durée d’utilisation, en mois").fill("84");
  await form.getByLabel("Facture (facultatif)").setInputFiles({ name: "facture.png", mimeType: "image/png", buffer: PNG });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); // the form fits the phone
  await form.getByRole("button", { name: "Enregistrer l’immobilisation" }).click();
  await expect(form).toBeHidden(); // saved, the sheet closes on the register

  // §7.1 A, by fiscal year (January–December by default).
  const asset = page.getByRole("region", { name: "Groupe électrogène" });
  await expect(asset).toContainText(/Coût\s*47\s350,00\sDH/);
  const showSchedule = () => asset.getByText("Plan d’amortissement", { exact: true }).click(); // folded by default
  await showSchedule();
  const schedule = asset.getByRole("table", { name: "Plan d’amortissement · Groupe électrogène" }).getByRole("row");
  await expect(schedule).toHaveCount(9);
  await expect(schedule.nth(1)).toContainText(/2026\s*4\s*2\s254,76\sDH\s*2\s254,76\sDH\s*45\s095,24\sDH/);
  await expect(schedule.nth(2)).toContainText(/2027\s*12\s*6\s764,29\sDH\s*9\s019,05\sDH\s*38\s330,95\sDH/);
  await expect(schedule.nth(3)).toContainText(/2028\s*12\s*6\s764,28\sDH/);
  await expect(schedule.nth(8)).toContainText(/2033\s*8\s*4\s509,52\sDH\s*47\s350,00\sDH\s*0,00\sDH/);
  const receipt = await page.request.get((await asset.getByRole("link", { name: "facture" }).getAttribute("href"))!);
  expect(Buffer.from(await receipt.body()).equals(PNG)).toBe(true);

  // FC1: D 23321 / C 5161 (CA) on the day of acquisition.
  await page.goto("/fr/books?view=journals&month=2026-09");
  const entry = page.getByRole("table").filter({ hasText: "Acquisition : Groupe électrogène" });
  await expect(entry.getByRole("row").filter({ hasText: /^23321 / })).toContainText(/47\s350,00/);
  await expect(entry.getByRole("row").filter({ hasText: /^5161 / })).toContainText(/47\s350,00/);

  // Disposed of on 15 Nov 2026: September and October are used, cumulative(2) = 1 127,38, posted by the disposal.
  await page.goto("/fr/assets");
  await asset.getByText("Céder ou mettre au rebut", { exact: true }).click();
  await asset.getByLabel("Date de cession").fill("2026-11-15");
  await asset.getByLabel("Prix de cession (0 si mise au rebut)").fill("30000");
  await asset.getByLabel("Encaissé").selectOption("bank");
  await asset.getByRole("button", { name: "Enregistrer la cession" }).click();
  await expect(asset).toContainText(/Cédée le 15 novembre 2026 pour 30\s000,00\sDH/);
  if (!(await asset.getByRole("table").isVisible())) await showSchedule(); // the page streams in again once saved
  await expect(schedule).toHaveCount(2);
  await expect(schedule.nth(1)).toContainText(/2026 · jusqu’à la cession\s*2\s*1\s127,38\sDH/);
  await expect(asset.getByText("Céder ou mettre au rebut", { exact: true })).toHaveCount(0);
  await page.goto("/fr/books?view=journals&month=2026-11");
  const journal = (label: string, account: string) => page.getByRole("table").filter({ hasText: label }).getByRole("row").filter({ hasText: new RegExp(`^${account} `) });
  await expect(journal("Dotation aux amortissements : Groupe électrogène", "61933")).toContainText(/1\s127,38/);
  await expect(journal("Cession : Groupe électrogène", "6513")).toContainText(/46\s222,62/);
  await expect(journal("Prix de cession : Groupe électrogène", "7513")).toContainText(/30\s000,00/);

  // The accountant reads the register without its forms; a worker gets nothing (FX2).
  await query(`UPDATE "Membership" SET role = 'accountant' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/assets");
  await showSchedule();
  await expect(schedule).toHaveCount(2);
  await expect(page.getByText("Ajouter une immobilisation", { exact: true })).toHaveCount(0);
  await query(`UPDATE "Membership" SET role = 'worker' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.reload();
  await expect(page.getByRole("region", { name: "Groupe électrogène" })).toHaveCount(0);
  await expect(page.getByText("Les immobilisations sont réservées au propriétaire, au gérant et au comptable.")).toBeVisible();

  // Arabic, right to left, for the accountant.
  await query(`UPDATE "Membership" SET role = 'accountant' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/ar/assets");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("الأصول الثابتة");
  await page.getByText("جدول الاهتلاك", { exact: true }).click();
  await expect(page.getByRole("table", { name: "جدول الاهتلاك · Groupe électrogène" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); // the tables scroll, not the page
});

// T145 (SPEC-finance FC1, FQ23): an asset bought on credit owes its cost on 4481; the owner pays part of it later from
// its sheet, more than is owed being refused, and the rest due goes down. Rules: finance/assets.int.test.ts.
test("the owner pays later for an asset bought on credit; more than is owed is refused", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage du Crédit Fournisseur");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/assets");
  await page.getByRole("button", { name: "Ajouter une immobilisation" }).click();
  const form = page.getByRole("dialog", { name: "Ajouter une immobilisation" });
  await form.getByLabel("Désignation").fill("Silo à aliment");
  await form.getByLabel("Catégorie").selectOption("equipment");
  await form.getByLabel("Date d’acquisition").fill("2026-09-18");
  await form.getByLabel("Date de mise en service").fill("2026-09-18");
  await form.getByLabel("Coût d’acquisition (montant de la facture, TVA comprise)").fill("47 350");
  await form.getByLabel("Durée d’utilisation, en mois").fill("84");
  await form.getByLabel("Paiement").selectOption("credit");
  await form.getByRole("button", { name: "Enregistrer l’immobilisation" }).click();
  await expect(form).toBeHidden();
  const asset = page.getByRole("region", { name: "Silo à aliment" });
  await expect(asset).toContainText(/Reste dû : 47\s350,00\sDH/);

  await asset.getByRole("button", { name: "Payer la dette" }).click();
  const pay = page.getByRole("dialog", { name: "Payer la dette · Silo à aliment" });
  await pay.getByLabel("Montant payé").fill("50 000");
  await pay.getByRole("combobox", { name: /^Paiement/ }).selectOption("cash");
  await pay.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(pay.getByRole("alert")).toHaveText("Ce paiement dépasse ce qui est dû au fournisseur.");
  await pay.getByLabel("Montant payé").fill("20 000"); // T147: the refused sheet kept the rest (next test)
  await pay.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(pay).toBeHidden(); // saved, the sheet closes
  await expect(asset).toContainText(/Reste dû : 27\s350,00\sDH/);
  const paid = async () =>
    await query<{ account: string; debit: string; credit: string }>(
      `SELECT l.account, l."debitCentimes"::text AS debit, l."creditCentimes"::text AS credit FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."entryId"
       WHERE j."organizationId" = ${orgOf} AND j."sourceId" LIKE 'asset:%:pay:%' ORDER BY l.account`,
      [e164],
    );
  await expect.poll(paid).toEqual([{ account: "4481", debit: "2000000", credit: "0" }, { account: "5161", debit: "0", credit: "2000000" }]);
});

// T147 (T145's defect, as T144's /treasury sheet): React reset a form whose `action` is a function once it had run, so a
// refused payment's sheet came back empty. Refused, it keeps what was typed: only the amount is corrected. Saved, the
// next payment carries a new id (the server takes a known id as a retry, and would post nothing).
test("a refused asset payment keeps what was typed; the next one is a new payment", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage du Paiement Refusé");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/assets");
  await page.getByRole("button", { name: "Ajouter une immobilisation" }).click();
  const form = page.getByRole("dialog", { name: "Ajouter une immobilisation" });
  await form.getByLabel("Désignation").fill("Silo à aliment");
  await form.getByLabel("Catégorie").selectOption("equipment");
  await form.getByLabel("Date d’acquisition").fill("2026-09-18");
  await form.getByLabel("Date de mise en service").fill("2026-09-18");
  await form.getByLabel("Coût d’acquisition (montant de la facture, TVA comprise)").fill("47 350");
  await form.getByLabel("Durée d’utilisation, en mois").fill("84");
  await form.getByLabel("Paiement").selectOption("credit");
  await form.getByRole("button", { name: "Enregistrer l’immobilisation" }).click();
  await expect(form).toBeHidden();
  await page.getByRole("region", { name: "Silo à aliment" }).getByRole("button", { name: "Payer la dette" }).click();
  const pay = page.getByRole("dialog", { name: "Payer la dette · Silo à aliment" });
  await pay.getByLabel("Montant payé").fill("50 000");
  await pay.getByRole("combobox", { name: /^Paiement/ }).selectOption("cash");
  await pay.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(pay.getByRole("alert")).toHaveText("Ce paiement dépasse ce qui est dû au fournisseur.");
  await expect(pay.getByLabel("Montant payé")).toHaveValue("50 000");
  await expect(pay.getByRole("combobox", { name: /^Paiement/ })).toHaveValue("cash");
  await pay.getByLabel("Montant payé").fill("20 000");
  await pay.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(pay).toBeHidden(); // saved, the sheet closes
  const asset = page.getByRole("region", { name: "Silo à aliment" });
  await expect(asset).toContainText(/Reste dû : 27\s350,00\sDH/);
  await asset.getByRole("button", { name: "Payer la dette" }).click();
  await pay.getByLabel("Montant payé").fill("7 350");
  await pay.getByRole("combobox", { name: /^Paiement/ }).selectOption("cash");
  await pay.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(pay).toBeHidden();
  await expect(asset).toContainText(/Reste dû : 20\s000,00\sDH/);
});
