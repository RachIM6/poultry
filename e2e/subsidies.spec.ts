import { expect, test } from "@playwright/test";
import { closeRun, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";

const orgOf = `(SELECT m."organizationId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1)`;

// T106 (SPEC-finance FC2, FQ17): the owner registers §7.1 A's generator, records the 14 205,00 subsidy that finances
// it on "Emprunts et subventions", reads its release by year, then finds the 2026 release on 7577 in the close run's
// preview and posts it. The refusals, the roles, the reruns and the cash book in detail:
// src/modules/finance/subsidies.int.test.ts; the release: finance/domain/subsidies.test.ts.
test("the owner records a subsidy with the asset it finances, reads its release by year, and posts the year's release on 7577", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Subventions");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await scopeRemembered(page);
  await pushAs(page, [{ type: "finance.createTreasuryAccount", payload: { id: crypto.randomUUID(), kind: "bank", name: "Banque Populaire" } }]);

  await page.goto("/fr/assets");
  await page.getByRole("button", { name: "Ajouter une immobilisation" }).click(); // a sheet (tasks/plan-ui-cleanup.md §2.7)
  const asset = page.getByRole("dialog", { name: "Ajouter une immobilisation" });
  await asset.getByLabel("Désignation").fill("Groupe électrogène");
  await asset.getByLabel("Catégorie").selectOption("equipment");
  await asset.getByLabel("Date d’acquisition").fill("2026-09-18");
  await asset.getByLabel("Date de mise en service").fill("2026-09-18");
  await asset.getByLabel("Coût d’acquisition (montant de la facture, TVA comprise)").fill("47 350");
  await asset.getByLabel("Durée d’utilisation, en mois").fill("84");
  await asset.getByLabel("Paiement").selectOption("cash");
  await asset.getByRole("button", { name: "Enregistrer l’immobilisation" }).click();
  await expect(asset).toBeHidden(); // saved, the sheet closes on the register
  await expect(page.getByRole("region", { name: "Groupe électrogène" })).toBeVisible();

  await page.goto("/fr/loans");
  await page.getByRole("navigation", { name: "Emprunts et subventions" }).getByRole("link", { name: /^Subventions/ }).click(); // the subsidies' tab
  await expect(page.getByText("Aucune subvention.")).toBeVisible();
  await page.getByRole("button", { name: "Ajouter une subvention" }).click();
  const form = page.getByRole("dialog", { name: "Ajouter une subvention" });
  await form.getByLabel("Objet de la subvention").fill("Aide à l’équipement");
  await form.getByLabel("Organisme qui l’accorde").fill("Fonds de développement agricole");
  await form.getByLabel("Montant de la subvention").fill("14 205");
  // T145 (FC2, FQ17): granted on 20 September, received later from the subsidy's own form (reception left empty here).
  await form.getByLabel("Date d’octroi").fill("2026-09-20");
  await form.getByLabel("Compte bancaire de réception").selectOption({ label: "Banque Populaire" });
  await form.getByRole("group", { name: "Immobilisations financées" }).getByLabel("Groupe électrogène").check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); // the form fits the phone
  await form.getByRole("button", { name: "Enregistrer la subvention" }).click();
  await expect(form).toBeHidden(); // saved, the sheet closes on the subsidy

  const subsidy = page.getByRole("region", { name: "Aide à l’équipement" });
  await expect(subsidy).toContainText(/Fonds de développement agricole · 14\s205,00\sDH · accordée le 20 septembre 2026, pas encore reçue · Banque Populaire/);
  const received = async () =>
    await query<{ granted: string; received: string | null }>(
      `SELECT to_char(s."grantedOn", 'YYYY-MM-DD') AS granted, to_char(s."receivedOn", 'YYYY-MM-DD') AS received FROM "Subsidy" s WHERE s."organizationId" = ${orgOf}`,
      [e164],
    );
  expect(await received()).toEqual([{ granted: "2026-09-20", received: null }]);
  // T147: received in a locked month, refused; the day typed stays, and only it is changed.
  const lock = `INSERT INTO "LockedPeriod" ("organizationId", "legalEntityId", month, "lockedBy")
    SELECT l."organizationId", l.id, '2026-09', m."userId" FROM "LegalEntity" l JOIN "Membership" m ON m."organizationId" = l."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`;
  await query(lock, [e164]);
  const receivedOn = subsidy.getByLabel("Date de réception · Aide à l’équipement");
  await receivedOn.fill("2026-09-25");
  await subsidy.getByRole("button", { name: "Enregistrer la réception" }).click();
  await expect(subsidy.getByRole("alert")).toHaveText("Cette période est clôturée : aucune écriture ne peut y être ajoutée.");
  await expect(receivedOn).toHaveValue("2026-09-25");
  await receivedOn.fill("2026-10-05");
  await subsidy.getByRole("button", { name: "Enregistrer la réception" }).click();
  await expect.poll(received).toEqual([{ granted: "2026-09-20", received: "2026-10-05" }]);
  await expect(subsidy).toContainText("Accordée le 20 septembre 2026");
  await expect(subsidy.getByRole("button", { name: "Enregistrer la réception" })).toHaveCount(0);

  // §7.1 A: 676,43 in 2026, 2 029,29 in 2027, 14 205,00 released by the end of the generator's life (2033).
  await expect(subsidy).toContainText(/Fonds de développement agricole · 14\s205,00\sDH · reçue le 5 octobre 2026 · Banque Populaire/);
  await expect(subsidy).toContainText("Immobilisations financées : Groupe électrogène");
  const showYears = () => subsidy.getByText("Reprise par exercice", { exact: true }).click(); // folded by default
  await showYears();
  const years = subsidy.getByRole("table", { name: "Reprise par exercice · Aide à l’équipement" }).getByRole("row");
  await expect(years).toHaveCount(9); // header, 2026 to 2033
  await expect(years.nth(1)).toContainText(/^2026\s*676,43\sDH\s*676,43\sDH\s*13\s528,57\sDH$/);
  await expect(years.nth(2)).toContainText(/^2027\s*2\s029,29\sDH\s*2\s705,72\sDH/);
  await expect(years.last()).toContainText(/^2033.*14\s205,00\sDH\s*0,00\sDH$/);

  // The close run's preview: the subsidy release, D 1319 / C 7577 676,43, next to the depreciation.
  await page.goto("/fr/closing?year=2026");
  const release = page.getByRole("region", { name: "Quote-part des subventions d’investissement" });
  await expect(release).toContainText("À comptabiliser.");
  const rows = release.getByRole("table", { name: "Écriture · Quote-part des subventions d’investissement" }).getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText(/^1319 Subventions d’investissement inscrites au compte de produits et charges\s*676,43/);
  await expect(rows.nth(2)).toContainText(/^7577 Reprises sur subventions d’investissement de l’exercice\s*676,43/);
  await page.getByRole("button", { name: "Comptabiliser les écritures de clôture" }).click();
  await expect(page.getByText("Écritures comptabilisées : 2.")).toBeVisible(closeRun);
  await expect(release).toContainText("Comptabilisée, sans changement.");

  await page.goto("/fr/books?view=journals&month=2026-12");
  const entry = page.getByRole("table").filter({ hasText: "31 décembre 2026 · Quote-part des subventions d’investissement virée au résultat" });
  await expect(entry.getByRole("row").filter({ hasText: /^7577 / })).toContainText(/676,43/);

  // The accountant reads the subsidy without the form (FCX1); a worker gets nothing (FX2).
  await query(`UPDATE "Membership" SET role = 'accountant' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/loans?tab=subsidies");
  await showYears();
  await expect(years.nth(1)).toContainText("676,43");
  await expect(page.getByText("Ajouter une subvention", { exact: true })).toHaveCount(0);
  await query(`UPDATE "Membership" SET role = 'worker' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.reload();
  await expect(page.getByRole("region", { name: "Aide à l’équipement" })).toHaveCount(0);
  await expect(page.getByText("Les emprunts et subventions sont réservés au propriétaire, au gérant et au comptable.")).toBeVisible();
});
