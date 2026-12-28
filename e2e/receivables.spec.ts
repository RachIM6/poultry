import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, pushAs, query, roleRemembered, scopeRemembered } from "./auth";
import { orgOf } from "./screens";

// T22 acceptance (browser part): what a buyer owes, their cheque with its due date, and later payments recorded offline,
// no more than what is owed. The balance rule is unit-tested; the due-date reminder is checked on the server
// (src/modules/sales/receivables.int.test.ts).
test("a buyer's balance and cheque show offline, and later payments bring it to zero", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Créances");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(30));
  const buyer = crypto.randomUUID();
  const sale = (payload: object) => ({
    type: "sales.recordSale",
    payload: { id: crypto.randomUUID(), batchId: ids.batch, buyerId: buyer, day: farmDaysAgo(1), birds: 100, farmWeightGrams: 200_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", ...payload },
  });
  await pushAs(page, [
    { type: "sales.createBuyer", payload: { id: buyer, name: "Abattoir Atlas", phone: null, type: "abattoir" } },
    // 200 kg × 15 DH = 3 000 DH each: a cheque due in 10 days, and a credit with 500 DH paid
    sale({ paymentMethod: "cheque", paidCentimes: "0", instrument: { number: "0012345", dueOn: farmDaysAgo(-10) } }),
    sale({ paymentMethod: "credit", paidCentimes: "50000", instrument: null }),
  ]);

  await page.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: the "Plus" tab
  await page.getByRole("link", { name: "Créances des acheteurs" }).click();
  await controlled(page);
  const owes = page.getByText(/^Abattoir Atlas doit/);
  await expect(owes).toHaveText(/doit 5.500,00\sDH$/); // pulled
  await expect(page.getByText(/^Chèque n° 0012345 : 3.000,00\sDH, échéance le/)).toBeVisible();
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  const pay = async (amount: string) => {
    await page.getByRole("button", { name: "Enregistrer un paiement" }).click();
    await page.getByLabel("Montant reçu (DH)").fill(amount);
    await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  };
  await pay("6000");
  await expect(page.getByRole("alert").filter({ hasText: "Ce paiement dépasse ce que l’acheteur doit." })).toBeVisible();
  await page.getByRole("button", { name: "Annuler" }).click();
  await pay("2500");
  await expect(owes).toHaveText(/doit 3.000,00\sDH$/);

  const reload = await page.reload(); // still offline: the shell and the data come from the phone
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(owes).toHaveText(/doit 3.000,00\sDH$/);
  await pay("3000");
  await expect(page.getByText("Aucun acheteur ne doit d’argent.")).toBeVisible();

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ paid: string }>(
      `SELECT SUM(p."amountCentimes")::text AS paid FROM "BuyerPayment" p
       JOIN "Membership" m ON m."organizationId" = p."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ paid: "550000" }]);
});

// T31 (FN11, FN12): a cheque received comes back unpaid, offline: the buyer owes it again and can't buy on credit until
// the owner lifts the block. The postings are checked on the server (src/modules/finance/instruments.int.test.ts).
test("a cheque marked unpaid offline is owed again and blocks the buyer, until the owner lifts it", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Chèques");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(30));
  const buyer = crypto.randomUUID();
  await pushAs(page, [
    { type: "sales.createBuyer", payload: { id: buyer, name: "Hamid Volailles", phone: null, type: "trader" } },
    // 200 kg × 15 DH = 3 000 DH, all of it by cheque
    {
      type: "sales.recordSale",
      payload: { id: crypto.randomUUID(), batchId: ids.batch, buyerId: buyer, day: farmDaysAgo(1), birds: 100, farmWeightGrams: 200_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "cheque", paidCentimes: "300000", instrument: { number: "0099", dueOn: farmDaysAgo(-5) } },
    },
  ]);

  await page.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: the "Plus" tab
  await page.getByRole("link", { name: "Créances des acheteurs" }).click();
  await controlled(page);
  const cheque = page.getByRole("list", { name: "Chèques et traites reçus" }).getByRole("listitem");
  await expect(cheque).toContainText(/Chèque n° 0099 de Hamid Volailles : 3.000,00\sDH/); // pulled
  await expect(page.getByText("Aucun acheteur ne doit d’argent.")).toBeVisible();
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  await cheque.getByLabel(/^Autres actions : Chèque n° 0099/).click(); // the next state is the button, the others in « ⋯ »
  await cheque.getByRole("button", { name: "Impayé" }).click();
  await expect(page.getByText("Aucun chèque ni traite en attente.")).toBeVisible();
  await expect(page.getByText(/^Hamid Volailles doit/)).toHaveText(/doit 3.000,00\sDH$/);
  await expect(page.getByText("Hamid Volailles : crédit bloqué après un impayé")).toBeVisible();

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ state: string; blocked: boolean }>(
      `SELECT s.state, b."creditBlocked" AS blocked FROM "InstrumentStatus" s JOIN "Buyer" b ON b."organizationId" = s."organizationId"
       JOIN "Membership" m ON m."organizationId" = s."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ state: "unpaid", blocked: true }]);

  await page.getByRole("button", { name: "Lever le blocage" }).click();
  await expect(page.getByText("Hamid Volailles : crédit bloqué après un impayé")).toHaveCount(0);
  await outboxEmpty(page);
  await expect.poll(server).toEqual([{ state: "unpaid", blocked: false }]);
});

// T33 (FN12): ageing on each owing buyer, and the owner approving a credit sale that went past the limit and setting
// the limit, offline. A manager's sale past the limit is marked pending on the server (src/modules/sales/credit.int.test.ts);
// here the owner's own sale is marked pending in SQL to stand for one.
test("the owner sees what a buyer owes by age, approves a credit past the limit and sets the limit, offline", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Plafonds");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(40));
  const [buyer, sale] = [crypto.randomUUID(), crypto.randomUUID()];
  await pushAs(page, [
    { type: "sales.createBuyer", payload: { id: buyer, name: "Karim Volailles", phone: null, type: "trader" } },
    // 200 kg × 15 DH = 3 000 DH on credit, 20 days ago
    { type: "sales.recordSale", payload: { id: sale, batchId: ids.batch, buyerId: buyer, day: farmDaysAgo(20), birds: 100, farmWeightGrams: 200_000, buyerWeightGrams: null, pricePerKgCentimes: "1500", paymentMethod: "credit", paidCentimes: "0", instrument: null } },
  ]);
  await expect.poll(async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM "Sale" WHERE id = $1`, [sale]))[0].n).toBe(1);
  await query(`UPDATE "Sale" SET "creditApproval" = 'pending' WHERE id = $1`, [sale]);
  // The phone reads records from the change log: add the sale's pending version to it, as recordChange would.
  await query(
    `INSERT INTO "Change" ("organizationId", version, entity, "entityId", data)
     SELECT s."organizationId", (SELECT version FROM "SyncVersion" v WHERE v."organizationId" = s."organizationId") + 1, 'sale', s.id,
            (SELECT data FROM "Change" c WHERE c."entityId" = s.id ORDER BY version DESC LIMIT 1) || '{"creditApproval":"pending"}'::jsonb
     FROM "Sale" s WHERE s.id = $1`,
    [sale],
  );
  await query(`UPDATE "SyncVersion" v SET version = version + 1 FROM "Sale" s WHERE s.id = $1 AND v."organizationId" = s."organizationId"`, [sale]);

  await page.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: the "Plus" tab
  await page.getByRole("link", { name: "Créances des acheteurs" }).click();
  await controlled(page);
  await expect(page.getByText(/^1–30 j : 3.000,00\sDH$/)).toBeVisible(); // pulled: 20 days past due
  const awaiting = page.getByRole("list", { name: "Crédits à approuver" }).getByRole("listitem");
  await expect(awaiting).toContainText(/Vente à crédit de 3.000,00\sDH à Karim Volailles/);
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));

  await awaiting.getByRole("button", { name: "Approuver" }).click();
  await expect(awaiting).toHaveCount(0);
  await page.getByRole("button", { name: "Modifier le plafond" }).click();
  await page.getByLabel("Plafond (DH, vide = sans plafond)").fill("5000");
  await page.getByRole("button", { name: "Enregistrer le plafond" }).click();
  const limit = page.getByRole("list", { name: "Plafonds de crédit" }).getByRole("listitem").filter({ hasText: "Karim Volailles" });
  await expect(limit).toContainText(/Plafond : 5.000,00\sDH/); // the row's limit cell

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ approval: string; limit: string }>(
      `SELECT s."creditApproval" AS approval, b."creditLimitCentimes"::text AS limit FROM "Sale" s JOIN "Buyer" b ON b.id = s."buyerId"
       JOIN "Membership" m ON m."organizationId" = s."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ approval: "approved", limit: "500000" }]);
});

// T142 (SPEC V2, FN11, CQ1, FN12): a sale paid by cheque typed on the sale form, with a new buyer's address and where the
// birds go; on /receivables the cheque is remitted to the bank, then cashed. A manager's credit sale past the buyer's
// limit waits for the owner, who alone sees « Approuver ». Rules: sale.test.ts, instruments.int.test.ts,
// sales/register-fields.int.test.ts, sales/credit.int.test.ts.
test("a cheque typed on the sale form is remitted then cashed; a manager's credit past the limit waits for the owner", async ({ page }) => {
  test.setTimeout(150_000);
  const e164 = await ownerWithFarm(page, "Élevage des Remises");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page, "ross-308", farmDaysAgo(30));
  const karim = crypto.randomUUID();
  await pushAs(page, [
    { type: "sales.createBuyer", payload: { id: karim, name: "Karim Volailles", phone: null, type: "trader" } },
    { type: "sales.setCreditLimit", payload: { buyerId: karim, limitCentimes: "100000" } }, // 1 000 DH
  ]);
  const sell = async (fill: () => Promise<void>) => {
    await page.goto(`/fr/batches?tab=ventes#${ids.batch}`);
    await page.getByRole("button", { name: "Nouvelle vente" }).click();
    await page.getByLabel("Nombre d’oiseaux").fill("100");
    await page.getByLabel("Poids à la ferme (kg)").fill("200");
    await page.getByLabel("Prix au kg (DH)").fill("15"); // 3 000 DH
    await fill();
    await page.getByRole("button", { name: "Enregistrer la vente" }).click();
    await expect(page.getByRole("button", { name: "Enregistrer la vente" })).toBeHidden(); // saved: the sheet closes only once the sale is written
  };

  await sell(async () => {
    await page.getByLabel("Acheteur", { exact: true }).selectOption({ label: "Nouvel acheteur" });
    await page.getByLabel("Nom de l’acheteur").fill("Abattoir Atlas");
    await page.getByLabel("Adresse de l’acheteur (facultatif)").fill("Zone industrielle, Berrechid");
    await page.getByText("Destination des oiseaux, si ce n’est pas l’acheteur (facultatif)").click();
    await page.getByLabel("Ferme ou établissement").fill("Rôtisserie Al Amal");
    await page.getByLabel("Adresse (facultatif)", { exact: true }).fill("Settat");
    await page.getByLabel("Mode de paiement").selectOption({ label: "Chèque" });
    await page.getByLabel("Montant reçu maintenant (DH)").fill("3000");
    await page.getByLabel("N° du chèque ou de la traite").fill("0077");
    await page.getByLabel("Échéance").fill(farmDaysAgo(-10));
  });

  await page.goto("/fr/receivables");
  const cheque = page.getByRole("list", { name: "Chèques et traites reçus" }).getByRole("listitem").filter({ hasText: "Chèque n° 0077" });
  await expect(cheque).toContainText(/Chèque n° 0077 de Abattoir Atlas : 3.000,00\sDH/);
  await expect(cheque).toContainText("En portefeuille");
  await cheque.getByRole("button", { name: "Remis à la banque" }).click();
  await expect(cheque).toContainText("Remis à la banque");
  await page.goto("/ar/receivables");
  await expect(page.getByRole("listitem").filter({ hasText: "0077" })).toContainText("مودع في البنك");
  await page.goto("/fr/receivables");
  await cheque.getByRole("button", { name: "Encaissé" }).click();
  await expect(page.getByText("Aucun chèque ni traite en attente.")).toBeVisible();
  await outboxEmpty(page);
  const server = async () =>
    await query<{ states: string; address: string; destination: string }>(
      `SELECT (SELECT string_agg(st.state, ',' ORDER BY st.state) FROM "InstrumentStatus" st WHERE st."organizationId" = s."organizationId") AS states,
              b.address, s."destinationName" || ', ' || s."destinationAddress" AS destination
       FROM "Sale" s JOIN "Buyer" b ON b.id = s."buyerId" JOIN "Membership" m ON m."organizationId" = s."organizationId"
       JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1 AND b.name = 'Abattoir Atlas'`,
      [e164],
    );
  await expect.poll(server).toEqual([{ states: "cashed,remitted", address: "Zone industrielle, Berrechid", destination: "Rôtisserie Al Amal, Settat" }]);

  // A manager sells 3 000 DH on credit to a buyer with a 1 000 DH limit: recorded, waiting for the owner.
  await query(`UPDATE "Membership" SET role = 'manager' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/dashboard");
  await roleRemembered(page, "manager");
  await sell(async () => {
    await page.getByLabel("Acheteur", { exact: true }).selectOption({ label: "Karim Volailles" });
    await page.getByLabel("Mode de paiement").selectOption({ label: "Crédit" });
    await page.getByLabel("Montant reçu maintenant (DH)").fill("0");
  });
  await outboxEmpty(page);
  await page.goto("/fr/receivables");
  const awaiting = page.getByRole("list", { name: "Crédits à approuver" }).getByRole("listitem");
  await expect(awaiting).toContainText(/Vente à crédit de 3.000,00\sDH à Karim Volailles/);
  await expect(awaiting.getByRole("button", { name: "Approuver" })).toHaveCount(0);
  await query(`UPDATE "Membership" SET role = 'owner' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto("/fr/dashboard");
  await roleRemembered(page, "owner");
  await page.goto("/fr/receivables");
  await expect(awaiting.getByRole("button", { name: "Approuver" })).toBeVisible();
});
