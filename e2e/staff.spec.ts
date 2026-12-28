import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, query, scopeRemembered } from "./auth";

// T70 (SPEC-m4 WF1): an employee added offline on /staff survives a reload and reaches the server once.
// Workers' view without wages is covered by src/modules/workforce/employees.int.test.ts.
test("an employee added offline survives a reload and syncs once", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage du Personnel");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await page.goto("/fr/dashboard");

  await page.getByRole("link", { name: "Plus", exact: true }).click();
  await page.getByRole("link", { name: "Personnel" }).click();
  await controlled(page);
  await expect(page.getByRole("button", { name: "Ajouter un ouvrier" })).toBeVisible(); // the farm reached the phone

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Ajouter un ouvrier" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Said A.");
  await page.getByLabel("Salaire par jour (DH)").fill("138,46");
  await page.getByLabel("Logé sur la ferme").check();
  await page.getByRole("checkbox", { name: "Bâtiment 1" }).check(); // the dashboard's hidden "Bâtiment 1" section stays in the DOM
  await page.getByRole("button", { name: "Enregistrer" }).click();
  const list = page.getByRole("list", { name: "Ouvriers" }).getByRole("listitem");
  await expect(list).toHaveCount(1);
  await expect(list.first()).toContainText(/Said A\.\s*Ouvrier avicole\s*Bâtiment 1 · 138,46\sDH par jour · logé sur la ferme · sans compte/);

  const reload = await page.reload(); // still offline: the shell and the data come from the phone
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(list).toHaveCount(1);

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = () =>
    query<{ name: string; wage: string }>(
      `SELECT e.name, e."dailyWageCentimes"::text AS wage FROM "Employee" e
       JOIN "Membership" m ON m."organizationId" = e."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ name: "Said A.", wage: "13846" }]);

  // T142 (SPEC-m4 WF1): his wage edited, then marked as left; a leaving day before his start is refused on the phone.
  // Rules: workforce employees.int.test.ts.
  await page.getByRole("button", { name: "Modifier Said A." }).click();
  const edit = page.getByRole("form", { name: "Modifier Said A." });
  await edit.getByLabel("Salaire par jour (DH)").fill("150");
  await edit.getByLabel("Entré le").fill(farmDaysAgo(10));
  await edit.getByLabel("Parti le (facultatif)").fill(farmDaysAgo(11));
  await edit.getByRole("button", { name: "Enregistrer" }).click();
  await expect(edit.getByRole("alert")).toHaveText("La date de départ est avant la date d’entrée.");
  await edit.getByLabel("Parti le (facultatif)").fill(farmDaysAgo(0));
  await edit.getByRole("button", { name: "Enregistrer" }).click();
  await expect(list.first()).toContainText(/150,00\sDH par jour/);
  await expect(list.first()).toContainText("parti le");
  await outboxEmpty(page);
  const left = () =>
    query<{ wage: string; leftOn: string }>(
      `SELECT e."dailyWageCentimes"::text AS wage, to_char(e."leftOn", 'YYYY-MM-DD') AS "leftOn" FROM "Employee" e
       JOIN "Membership" m ON m."organizationId" = e."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(left).toEqual([{ wage: "15000", leftOn: farmDaysAgo(0) }]);
  await page.goto("/ar/staff");
  await expect(page.getByRole("listitem").filter({ hasText: "Said A." })).toContainText("غادر في");
});
