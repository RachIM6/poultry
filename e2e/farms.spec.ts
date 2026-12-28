import { expect, test } from "@playwright/test";
import { controlled, login, outboxEmpty, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";
import { orgOf } from "./screens";

// T10 acceptance: a farm and 2 houses created offline survive a reload, then sync; a second phone sees them.
test("a farm and two houses created offline survive a reload, sync, and reach a second phone", async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Exploitation Atlas");
  await scopeRemembered(page);
  await page.goto("/fr/farms");
  await controlled(page); // shells precached
  await expect(page.getByText("Aucune ferme pour l’instant.")).toBeVisible();

  // setOffline alone doesn't cut the service worker's own fetches in Chromium; aborting every request does.
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  await page.getByRole("button", { name: "Ajouter une ferme" }).click();
  await page.getByLabel("Nom de la ferme").fill("Ferme du Plateau");
  await page.getByLabel("Région").fill("Casablanca-Settat");
  await page.getByLabel("Province").fill("Settat");
  await page.getByLabel("Commune").fill("Ben Ahmed");
  await page.getByLabel("Numéro d’autorisation").fill("ONSSA/26/0412");
  await page.getByLabel("Valable jusqu’au").fill("2027-03-31");
  await page.getByRole("dialog").getByRole("button", { name: "Enregistrer" }).click(); // the form opens in a sheet
  await expect(page.getByRole("heading", { name: "Ferme du Plateau" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Enregistré sur ce téléphone. L’envoi se fait dès qu’il y a du réseau.");

  for (const [name, type] of [["Bâtiment 1", "closed"], ["Bâtiment 2", "open"]]) {
    await page.getByRole("button", { name: "Ajouter un bâtiment" }).click();
    await page.getByLabel("Nom du bâtiment").fill(name);
    await page.getByLabel("Surface (m²)").fill("1200");
    await page.getByLabel("Capacité (oiseaux)").fill("12000");
    await page.getByLabel("Type").selectOption(type);
    await page.getByRole("dialog").getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText(name)).toBeVisible();
  }

  const reload = await page.reload();
  expect(reload?.fromServiceWorker()).toBe(true); // the static shell, from the precache
  await expect(page.getByRole("heading", { name: "Ferme du Plateau" })).toBeVisible();
  await expect(page.getByText(/m² · .* oiseaux · Bâtiment fermé \(ambiance contrôlée\)/)).toBeVisible();
  await expect(page.getByText(/m² · .* oiseaux · Bâtiment ouvert/)).toBeVisible();

  await context.unroute("**");
  await context.setOffline(false); // the "online" event starts a sync
  await outboxEmpty(page);
  const housesOnServer = async () =>
    (
      await query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "House" h JOIN "Membership" m ON m."organizationId" = h."organizationId"
         JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
        [e164],
      )
    )[0].n;
  await expect.poll(housesOnServer).toBe(2);

  // The owner's second phone: same account, empty phone database, gets everything on its first pull.
  const otherPhone = await browser.newContext({ ...test.info().project.use });
  const second = await otherPhone.newPage();
  await login(second, "fr", `0${e164.slice(4)}`);
  await expect(second).toHaveURL(/\/fr\/dashboard$/);
  await scopeRemembered(second);
  await second.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: farms are under "Plus"
  // /more's own link: the dashboard's empty state (no farm pulled yet) has one of the same name, and Next keeps the
  // dashboard in the page, hidden, after the tap (Activity). Resolved just before the switch, a click waits on it forever.
  await second.getByRole("region", { name: "Élevage", exact: true }).getByRole("link", { name: "Fermes et bâtiments" }).click();
  await second.getByRole("link", { name: /Ferme du Plateau/ }).click();
  await expect(second.getByText("Bâtiment 1")).toBeVisible();
  await expect(second.getByText("Bâtiment 2")).toBeVisible();
  await expect(second.getByText(/ONSSA\/26\/0412/)).toBeVisible();
  await otherPhone.close();
});

// T142 (SPEC F2, F4, CQ1, SPEC-m3 B10): the owner edits a farm (GPS, the register's people, the dead-on-arrival claim
// threshold) and a house. Half a GPS position is refused on the phone. Rules: farm-registry farms.int.test.ts,
// register-fields.int.test.ts, flock/domain/batch.test.ts.
test("the owner edits a farm's GPS, register fields and claim threshold, and a house", async ({ page }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Exploitation des Modifications");
  await scopeRemembered(page);
  const [farm, house] = [crypto.randomUUID(), crypto.randomUUID()];
  await pushAs(page, [
    { type: "farm-registry.createFarm", payload: { id: farm, name: "Ferme Atlas", region: "R", province: "P", commune: "C", gps: null, onssa: null } },
    { type: "farm-registry.createHouse", payload: { id: house, farmId: farm, name: "Bâtiment 1", areaM2: 1200, capacity: 12000, type: "closed" } },
  ]);

  await page.goto(`/fr/farms#${farm}`);
  await page.getByRole("button", { name: "Modifier : Ferme Atlas" }).click();
  await page.getByLabel("Latitude").fill("33,1");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "La position GPS et l’autorisation ONSSA se remplissent en entier ou pas du tout." })).toBeVisible();
  await page.getByLabel("Longitude").fill("-7,6");
  await page.getByLabel("Seuil de réclamation au couvoir (% de morts à l’arrivée, facultatif)").fill("1,5");
  await page.getByLabel("Détenteur des animaux").fill("Ahmed Bennani");
  await page.getByLabel("Vétérinaire sanitaire").fill("Dr Alaoui");
  await page.getByLabel("Technicien").fill("Youssef K.");
  await page.getByLabel("N° d’agrément d’importateur de poussins").fill("AGR-12");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText("33.1, -7.6")).toBeVisible();

  await page.getByRole("button", { name: "Modifier : Bâtiment 1" }).click();
  await page.getByLabel("Surface (m²)").fill("1500");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText(/^1.500 m² · 12.000 oiseaux/)).toBeVisible();
  await outboxEmpty(page);
  const server = async () =>
    await query<{ latitude: number; longitude: number; claim: number; holder: string; vet: string; technician: string; approval: string; area: number }>(
      `SELECT f.latitude, f.longitude, f."doaClaimThresholdPermille" AS claim, f."holderName" AS holder, f."vetName" AS vet, f."technicianName" AS technician,
              f."chickImportApproval" AS approval, h."areaM2" AS area
       FROM "Farm" f JOIN "House" h ON h."farmId" = f.id WHERE f."organizationId" = ${orgOf}`,
      [e164],
    );
  await expect.poll(server).toEqual([{ latitude: 33.1, longitude: -7.6, claim: 15, holder: "Ahmed Bennani", vet: "Dr Alaoui", technician: "Youssef K.", approval: "AGR-12", area: 1500 }]);

  await page.goto(`/ar/farms#${farm}`);
  await expect(page.getByText(/^1.500 م² · 12.000 طير/)).toBeVisible();
});
