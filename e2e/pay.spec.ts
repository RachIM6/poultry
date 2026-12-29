import { expect, test } from "@playwright/test";
import { farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";

// T77 (SPEC-m4 WF11, WF12, §2): with no labour figures entered, /staff shows gross pay and says the rates are missing;
// the owner validates the month and it is frozen on the server.
test("pay without labour figures shows gross only, says so, and is validated by the owner", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage de la Paie");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);
  const said = crypto.randomUUID();
  const today = farmDaysAgo(0);
  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { id: said, farmId: ids.farm, name: "Said A.", job: "worker", phone: null, housedOnFarm: true, startedOn: farmDaysAgo(60), leftOn: null, dailyWageCentimes: "15000", cnssNumber: null, houseIds: [] } },
  ]);

  await page.goto("/fr/staff?tab=presence");
  // Today present, through the attendance form (an id per employee and day).
  const attendance = page.getByRole("form", { name: "Modifier la présence" });
  await attendance.getByRole("button", { name: "Enregistrer la présence" }).click();

  await page.getByRole("navigation", { name: "Personnel" }).getByRole("link", { name: "Paie" }).click(); // the page's tabs
  const pay = page.getByRole("region", { name: "Paie" });
  await expect(pay.getByRole("row", { name: /Said A\./ })).toContainText(/1\s*150,00\sDH\s*—\s*0,00\sDH\s*150,00\sDH/);
  await expect(pay.getByRole("note")).toContainText("aucune cotisation n’est calculée");

  // The month in words in both languages, not 2026-11.
  const month = (locale: string) => new Intl.DateTimeFormat(locale, { numberingSystem: "latn", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${today.slice(0, 7)}-01T00:00:00Z`));
  await page.goto("/ar/staff?tab=pay");
  await expect(page.getByRole("button", { name: `المصادقة على أجور ${month("ar-MA")}` })).toBeVisible();
  await page.goto("/fr/staff?tab=pay");
  await pay.getByRole("button", { name: `Valider la paie de ${month("fr")}` }).click();
  await expect(pay).toContainText("Paie validée le"); // saved on the phone
  await outboxEmpty(page);
  const server = () =>
    query<{ month: string }>(
      `SELECT p.month FROM "PayMonth" p JOIN "Membership" m ON m."organizationId" = p."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ month: today.slice(0, 7) }]);

  // The month's wages paid from the cash box: once, and in the books (D 4432 / C 5161).
  const wages = pay.getByRole("form", { name: "Payer les salaires : 150,00 DH" });
  await wages.getByLabel("Payé depuis").selectOption({ label: "la caisse" });
  await wages.getByRole("button", { name: "Payer les salaires : 150,00 DH" }).click();
  await expect(pay).toContainText(/Salaires payés : 150,00.DH le .* \(la caisse\)/);
  const booked = async () =>
    (
      await query<{ account: string; debit: string; credit: string }>(
        `SELECT l.account, l."debitCentimes"::text AS debit, l."creditCentimes"::text AS credit FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."entryId"
         JOIN "Membership" m ON m."organizationId" = j."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1 AND j.label = 'Salaires payés' ORDER BY l.account`,
        [e164],
      )
    ).map((l) => `${l.account} ${l.debit} ${l.credit}`);
  await expect.poll(booked, { timeout: 20_000 }).toEqual(["4432 15000 0", "5161 0 15000"]);
});

// T145 (SPEC-m4 WF11, §2, FQ14): the owner types the SMAG and the CNSS and AMO rates with their source; the month's pay
// then takes the employee's part, warns of a wage under the SMAG, and recovers an advance from what is left, the rest
// still owed. 1 day at 150,00: employee 4 % + 2 % = 9,00; employer 8 % + 6 % = 21,00; an advance of 200,00 recovers
// 141,00 and 59,00 stays owed; net 0,00. Rules: workforce/domain/pay.test.ts, pay.int.test.ts.
test("with the labour rules typed, the pay shows the contributions, the SMAG warning and an advance still owed", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage des Cotisations");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);
  const said = crypto.randomUUID();
  const today = farmDaysAgo(0);
  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { id: said, farmId: ids.farm, name: "Said A.", job: "worker", phone: null, housedOnFarm: true, startedOn: farmDaysAgo(60), leftOn: null, dailyWageCentimes: "15000", cnssNumber: null, houseIds: [] } },
    { type: "workforce.recordAdvance", payload: { id: crypto.randomUUID(), employeeId: said, day: today, amountCentimes: "20000", deductMonth: today.slice(0, 7), note: null } },
  ]);
  await page.goto("/fr/staff?tab=presence");
  await page.getByRole("form", { name: "Modifier la présence" }).getByRole("button", { name: "Enregistrer la présence" }).click();

  await page.getByRole("navigation", { name: "Personnel" }).getByRole("link", { name: "Paie" }).click();
  const pay = page.getByRole("region", { name: "Paie" });
  await pay.getByRole("button", { name: "Saisir le SMAG et les taux" }).click();
  const rules = page.getByRole("dialog", { name: "Saisir le SMAG et les taux" });
  await rules.getByLabel("Source (document, date, page)").fill("Circulaire CNSS, page 2");
  await rules.getByLabel("En vigueur à partir du").fill(`${today.slice(0, 7)}-01`);
  await rules.getByLabel("SMAG par jour (DH)").fill("160");
  await rules.getByLabel("Taux salarié sur la part plafonnée (%)").fill("4");
  await rules.getByLabel("Taux salarié sur tout le brut (%)").fill("2");
  await rules.getByLabel("Taux patronal sur la part plafonnée (%)").fill("8");
  await rules.getByLabel("Taux patronal sur tout le brut (%)").fill("6");
  await rules.getByLabel("Plafond mensuel (DH)").fill("6 000");
  await rules.getByRole("button", { name: "Enregistrer les taux" }).click();
  await expect(rules).toBeHidden();

  const row = pay.getByRole("row", { name: /Said A\./ });
  await expect(row).toContainText("sous le SMAG saisi");
  await expect(row).toContainText(/1\s*150,00\sDH\s*9,00\sDH\s*141,00\sDH\s*reste dû : 59,00\sDH\s*0,00\sDH/);
  const day1 = new Intl.DateTimeFormat("fr", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${today.slice(0, 7)}-01T00:00:00Z`));
  await expect(pay).toContainText(`Taux en vigueur depuis le ${day1}, source : Circulaire CNSS, page 2. Part patronale : 21,00`);
  await expect(pay.getByRole("note")).toHaveCount(0); // no « aucune cotisation » note any more
  await outboxEmpty(page);
  const stored = async () =>
    await query<{ smag: string; rates: number[]; cap: string }>(
      `SELECT r."smagDailyCentimes"::text AS smag, ARRAY[r."employeeCappedBp", r."employeeUncappedBp", r."employerCappedBp", r."employerUncappedBp"] AS rates, r."monthlyCapCentimes"::text AS cap
       FROM "LabourRules" r JOIN "Membership" m ON m."organizationId" = r."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(stored).toEqual([{ smag: "16000", rates: [400, 200, 800, 600], cap: "600000" }]);
});
