import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, pushAs, query, referenceCached, scopeRemembered } from "./auth";

// T42 acceptance (browser part): the clean-out of a house after its closed batch, marked offline step by step; the
// downtime counts from the disinfection against the official 20 days (arrêté n° 2127-05, art. 4, CQ3); placing the next
// batch too early warns, never blocks (SPEC-m2-compliance BS4, BS5).
const frDay = (day: string) => new Intl.DateTimeFormat("fr", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

test("clean-out steps are marked offline, the downtime counts, and an early placement warns", async ({ page, context }) => {
  test.setTimeout(150_000);
  const e164 = await ownerWithFarm(page, "Élevage du Vide");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(45));
  await pushAs(page, [{ type: "flock.closeBatch", payload: { batchId: ids.batch, day: farmDaysAgo(3), reason: "Fin de lot" } }]);
  await page.goto("/fr/more");
  await page.getByRole("link", { name: "Nettoyage et vide sanitaire" }).click();
  await controlled(page);
  await referenceCached(page);
  const house = page.getByRole("region", { name: "Bâtiment 1" });
  await expect(house.getByRole("button", { name: "Commencer le nettoyage" })).toBeVisible();

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await house.getByRole("button", { name: "Commencer le nettoyage" }).click();
  await expect(house.getByRole("status")).toHaveText("Vide sanitaire : commence le jour de la désinfection.");
  await house.getByRole("button", { name: "Noter : Sortie du fumier" }).click();
  await house.getByRole("button", { name: "Enregistrer l’étape" }).click();
  await house.getByRole("button", { name: "Noter : Désinfection" }).click();
  await house.getByLabel("Produit", { exact: true }).fill("Virkon S"); // required: the server refuses a disinfection without it too
  await house.getByRole("button", { name: "Enregistrer l’étape" }).click();
  // T145 (§8 downtimeDay fixture): disinfected today, the 20 days end 20 days later.
  await expect(house.getByRole("status")).toHaveText(`Vide sanitaire : jour 1 sur 20 · fin le ${frDay(farmDaysAgo(-20))}`);

  await page.goto("/fr/batches"); // precached too
  await page.getByRole("button", { name: "Mettre en place une bande" }).click();
  await expect(page.getByText("Attention : 0 jours de vide sanitaire seulement, le minimum est de 20 jours (Arrêté n° 2127-05 du 15 décembre 2005, art. 4).")).toBeVisible();

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  await page.reload();
  const server = async () =>
    await query<{ steps: string[] }>(
      `SELECT array_agg(s.step ORDER BY s.id) AS steps FROM "Cleanout" c JOIN "CleanoutStep" s ON s."cleanoutId" = c.id
       JOIN "Membership" m ON m."organizationId" = c."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ steps: ["manureOut", "disinfection"] }]);

  // T145 (BS5): the farm's own rule, planning's one figure, replaces the 20 days on the clean-out and in the placement
  // warning; and the warning never blocks: the batch is placed. Rules: planning/plans.int.test.ts, cleanout.test.ts.
  await pushAs(page, [{ type: "planning.saveDowntime", payload: { id: crypto.randomUUID(), farmId: ids.farm, validFrom: farmDaysAgo(100), minDays: 25, source: "Cahier des charges de l’intégrateur" } }]);
  await page.goto("/fr/cleanout");
  await expect(house.getByRole("status")).toHaveText(`Vide sanitaire : jour 1 sur 25 · fin le ${frDay(farmDaysAgo(-25))}`);
  await page.goto("/fr/batches");
  await page.getByRole("button", { name: "Mettre en place une bande" }).click();
  await expect(page.getByText("Attention : 0 jours de vide sanitaire seulement, le minimum est de 25 jours (Cahier des charges de l’intégrateur).")).toBeVisible();
  await page.getByLabel("Souche").selectOption({ label: "Ross 308" });
  await page.getByLabel("Poussins placés").fill("1000");
  await page.getByLabel("Couvoir").fill("Couvoir Atlas");
  await page.getByLabel("N° de bon de livraison").fill("BL-0412");
  await page.getByLabel("Prix d’un poussin (DH)").fill("4,50");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Jour 0")).toBeVisible();
  await outboxEmpty(page);
  const placed = async () =>
    await query<{ placedOn: string }>(
      `SELECT to_char(b."placedOn", 'YYYY-MM-DD') AS "placedOn" FROM "Batch" b JOIN "Membership" m ON m."organizationId" = b."organizationId" JOIN "User" u ON u.id = m."userId"
       WHERE u."phoneNumber" = $1 AND b.status = 'open'`,
      [e164],
    );
  await expect.poll(placed).toEqual([{ placedOn: farmDaysAgo(0) }]);
});
