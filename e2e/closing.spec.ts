import { expect, test } from "@playwright/test";
import { batchTab, controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, pushAs, query, referenceCached, scopeRemembered } from "./auth";
import { orgOf } from "./screens";

const frDay = (day: string) => new Intl.DateTimeFormat("fr", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

// T24 acceptance, the whole lifecycle: a batch placed, fed, then all its birds sold offline. The last sale closes it on
// the phone at once; after the sync its cost per kg arrives, FN13's, read online as /results shows it (SPEC-finance §9
// "One cost per kg"); the house is free again. Since FN13 a cost of the batch is a quick expense charged to it: the
// batch screen links to /expenses, no other-cost form.
test("selling the last birds offline closes the batch; its cost per kg arrives with the sync and the house is free", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage de la Clôture");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(40)); // 1 000 chicks at 4,50 DH; feed bought at 4,50 DH/kg
  await pushAs(page, [{ type: "flock.recordDay", payload: { batchId: ids.batch, day: farmDaysAgo(39), changes: { feed: { stockItemId: ids.feed, grams: 100_000 } } } }]); // 450 DH
  // T145 (SPEC-finance §9 "M1 other costs"): an other cost recorded before FN13 (the mutation now refuses a new one,
  // flock/closing.int.test.ts), as the server holds it and sends it to the phone: listed read-only, with the link.
  const cost = { id: crypto.randomUUID(), batchId: ids.batch, day: farmDaysAgo(30), label: "Électricité", amountCentimes: "20000" };
  await query(
    `WITH org AS (SELECT ${orgOf} AS id),
          c AS (INSERT INTO "BatchCost" (id, "organizationId", "batchId", day, label, "amountCentimes") SELECT $2::uuid, id, $3::uuid, $4::date, $5, $6::bigint FROM org),
          v AS (INSERT INTO "SyncVersion" ("organizationId", version) SELECT id, 1 FROM org
                ON CONFLICT ("organizationId") DO UPDATE SET version = "SyncVersion".version + 1 RETURNING "organizationId", version)
     INSERT INTO "Change" ("organizationId", version, entity, "entityId", data) SELECT "organizationId", version, 'batchCost', $2::uuid, $7::jsonb FROM v`,
    [e164, cost.id, cost.batchId, cost.day, cost.label, cost.amountCentimes, JSON.stringify(cost)],
  );

  await page.goto(`/fr/batches?tab=ventes#${ids.batch}`);
  await controlled(page);
  await referenceCached(page);
  await expect(page.getByText("Oiseaux présents : 1 000")).toBeVisible();
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  const costs = page.getByRole("list", { name: "Autres charges" });
  await expect(costs.getByRole("listitem")).toHaveText([new RegExp(`^${frDay(cost.day)} · Électricité · 200,00\\sDH$`)]);
  await expect(costs.getByRole("button")).toHaveCount(0); // read-only: no correction nor cancel
  const addCost = page.getByRole("link", { name: "Ajouter une charge dans Dépense rapide" });
  await expect(addCost).toHaveAttribute("href", "/fr/expenses");
  await expect(page.getByRole("button", { name: "Ajouter une charge" })).toHaveCount(0);

  await page.getByRole("button", { name: "Nouvelle vente" }).click();
  await page.getByLabel("Nom de l’acheteur").fill("Abattoir Atlas");
  await page.getByLabel("Nombre d’oiseaux").fill("1000");
  await page.getByLabel("Poids à la ferme (kg)").fill("2000");
  await page.getByLabel("Prix au kg (DH)").fill("15");
  await page.getByLabel("Montant reçu maintenant (DH)").fill("30000");
  await page.getByRole("button", { name: "Enregistrer la vente" }).click();

  await expect(page.getByRole("link", { name: "Document d’origine (Français)" })).toBeVisible(); // still printable
  await expect(page.getByRole("button", { name: "Nouvelle vente" })).toHaveCount(0); // closed by its last sale
  await batchTab(page, "Bilan");
  const summary = page.getByRole("region", { name: "Bilan de la bande" });
  await expect(summary).toContainText("Tous les oiseaux ont été vendus.");
  await expect(summary).toContainText("Les chiffres définitifs arrivent à la prochaine synchronisation.");
  for (const gone of ["Saisir", "Nouvelle vente", "Clôturer la bande"]) {
    await expect(page.getByRole("button", { name: gone })).toHaveCount(0); // read-only
  }
  await expect(addCost).toHaveCount(0);
  await expect(costs.getByRole("listitem")).toHaveCount(1); // still listed once closed, in its summary, without the link

  await context.unroute("**");
  await context.setOffline(false);
  // FN13: chicks 4 500 DH + feed 450 DH + the old other cost 200 DH (M1 other costs are direct, SPEC-finance FC4) = 5 150 DH, no
  // expense, over 2 000 kg sold = 2,575 → 2,58 DH/kg.
  await expect(summary).toContainText(/Coût total : 5\s150,00\sDH/, { timeout: 30_000 });
  await expect(summary).toContainText(/Coût par kg vendu : 2,58\sDH/);
  await expect(summary).toContainText("Vendu : 2 000 kg");
  await pushAs(page, [
    {
      type: "flock.placeBatch",
      payload: { id: crypto.randomUUID(), houseId: ids.house, strainId: "ross-308", placedOn: farmDaysAgo(0), chicksPlaced: 1000, deadOnArrival: 0, hatchery: "H", deliveryNote: "BL", chickUnitPriceCentimes: "450", dayOldWeightGrams: null },
    },
  ]); // the house is free
});

// T142 (SPEC B6): a batch closed by hand, with its reason, from « Gestion »: a future day is refused on the phone; the
// summary then shows the reason in either language, the batch is read-only, and the server holds day and reason.
// Rules: flock/closing.int.test.ts.
test("the owner closes a batch by hand with a reason; the summary shows it", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage Clôture Manuelle");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(20));

  await page.goto(`/fr/batches#${ids.batch}`);
  await batchTab(page, "Gestion");
  await page.getByRole("button", { name: "Clôturer la bande" }).click();
  const sheet = page.getByRole("dialog", { name: "Clôturer la bande" });
  await sheet.getByLabel("Motif de la clôture").fill("Mortalité trop forte, abattage sanitaire");
  await sheet.getByLabel("Date").fill(farmDaysAgo(-1));
  await sheet.getByRole("button", { name: "Clôturer", exact: true }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Ce jour n’est pas encore arrivé.");
  await sheet.getByLabel("Date").fill(farmDaysAgo(1));
  await sheet.getByRole("button", { name: "Clôturer", exact: true }).click();

  await batchTab(page, "Bilan");
  const summary = page.getByRole("region", { name: "Bilan de la bande" });
  await expect(summary).toContainText("Motif : Mortalité trop forte, abattage sanitaire");
  await expect(summary).not.toContainText("Tous les oiseaux ont été vendus.");
  await expect(page.getByRole("button", { name: "Clôturer la bande" })).toHaveCount(0);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ status: string; closedOn: string; closeReason: string }>(
      `SELECT b.status, to_char(b."closedOn", 'YYYY-MM-DD') AS "closedOn", b."closeReason" FROM "Batch" b
       JOIN "Membership" m ON m."organizationId" = b."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ status: "closed", closedOn: farmDaysAgo(1), closeReason: "Mortalité trop forte, abattage sanitaire" }]);

  await page.goto(`/ar/batches#${ids.batch}`);
  await batchTab(page, "الحصيلة");
  await expect(page.getByRole("region", { name: "حصيلة الدفعة" })).toContainText("السبب: Mortalité trop forte, abattage sanitaire");
});
