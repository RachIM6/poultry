import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";
import { orgOf } from "./screens";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

// T32 acceptance (browser part): a quick expense recorded offline on the phone is posted once after sync, and shows in
// the treasury. Workers are refused on the server (src/modules/finance/treasury.int.test.ts).
test("a quick expense recorded offline is posted once after sync, and shows in the treasury", async ({ page, context }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Dépenses");
  await scopeRemembered(page);
  await farmWithBatch(page); // one batch, placed today: a shared expense of this month goes to it (FN14)
  await page.goto("/fr/dashboard");

  await page.getByRole("link", { name: "Plus", exact: true }).click(); // tasks/plan-ui.md U2: the "Plus" tab
  await page.getByRole("link", { name: "Dépense rapide" }).click();
  await controlled(page);
  await page.getByRole("button", { name: "Ajouter une caisse ou un compte" }).click();
  await page.getByLabel("Type").selectOption({ label: "Caisse" });
  await page.getByLabel("Nom").fill("Caisse ferme");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Caisse · Caisse ferme" })).toBeVisible();

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await page.getByLabel("Nature").selectOption({ label: "Électricité" });
  await page.getByLabel("Montant (DH)").fill("1200");
  await page.getByLabel("Payé avec").selectOption({ label: "Caisse · Caisse ferme" });
  await page.getByRole("button", { name: "Enregistrer la dépense" }).click();
  const recent = page.getByRole("list", { name: "Dernières dépenses" }).getByRole("listitem");
  await expect(recent).toHaveText([/^Électricité : 1.200,00\sDH, le/]);

  const reload = await page.reload(); // still offline: the shell and the data come from the phone
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(recent).toHaveCount(1);

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ expenses: number; entries: number }>(
      `SELECT (SELECT count(*)::int FROM "Expense" x WHERE x."organizationId" = m."organizationId") AS expenses,
              (SELECT count(*)::int FROM "JournalEntry" j WHERE j."organizationId" = m."organizationId" AND j."sourceModule" = 'finance') AS entries
       FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ expenses: 1, entries: 1 }]);

  // FN10: once the expense is on the server and the phone online, its receipt photo goes up.
  await expect(recent.getByText("Ajouter le reçu")).toBeVisible({ timeout: 20_000 });
  await recent.locator('input[type="file"]').setInputFiles({ name: "onee.png", mimeType: "image/png", buffer: PNG });
  await expect(recent.getByRole("link", { name: "Voir le reçu" })).toBeVisible({ timeout: 20_000 });

  await page.goto("/fr/treasury");
  await expect(page.getByRole("list", { name: "Soldes" }).getByRole("listitem").first()).toContainText(/Caisse · Caisse ferme\s*−1.200,00\sDH/);
  await expect(page.getByRole("row").filter({ hasText: "Dépense" }).getByRole("link", { name: /^Voir le reçu : / })).toBeVisible(); // WCAG 2.4.6: which receipt

  // T34: shared across this month's batches (the default), it is all this batch's.
  await page.goto("/fr/results");
  await expect(page.getByRole("row").nth(1)).toContainText(/réparti \(charges communes et salaires\) 1.200,00\sDH/);

  // tasks/plan-ui.md U11: the owner's home shows the cash at hand in its "Argent" card.
  await page.goto("/fr/dashboard");
  await expect(page.getByRole("region", { name: "Argent" })).toContainText(/Trésorerie disponible\s*−1.200,00\sDH/);

  // The wide sidebar lists the « Plus » groups itself (e2e/sidebar.spec.ts): no separate shortcuts any more (Membres is
  // under Compte, with the « Plus » screens).
  const nav = page.getByRole("navigation", { name: "Navigation principale" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(nav.getByRole("heading", { name: "Argent" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Ventes", exact: true })).toHaveCount(0);
});

// T119 (FC9): bank fees are paid from a bank account only; with none yet, the form says to add one first.
test("bank fees offer only bank accounts, and ask for one when there is none", async ({ page }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage des Frais");
  await scopeRemembered(page);
  await page.goto("/fr/expenses");
  const addAccount = async (kind: string, name: string) => {
    await page.getByRole("button", { name: "Ajouter une caisse ou un compte" }).click();
    await page.getByLabel("Type").selectOption({ label: kind });
    await page.getByLabel("Nom").fill(name);
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page.getByRole("listitem").filter({ hasText: `${kind} · ${name}` })).toBeVisible();
  };
  const paidWith = page.getByLabel("Payé avec").locator("option");
  await addAccount("Caisse", "Caisse ferme");
  await expect(paidWith).toHaveText(["Caisse · Caisse ferme", "À payer plus tard (fournisseur)"]);

  await page.getByLabel("Nature").selectOption({ label: "Frais bancaires" });
  await expect(paidWith).toHaveCount(0); // neither the cash box nor credit
  await page.getByLabel("Montant (DH)").fill("45");
  await page.getByRole("button", { name: "Enregistrer la dépense" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Les frais bancaires se paient depuis un compte bancaire : ajoutez-le d’abord." })).toBeVisible();
  await expect(page.getByRole("list", { name: "Dernières dépenses" }).getByRole("listitem")).toHaveCount(0);

  await addAccount("Banque", "Banque Populaire");
  await expect(paidWith).toHaveText(["Banque · Banque Populaire"]);
  await page.getByLabel("Nature").selectOption({ label: "Électricité" });
  await expect(paidWith).toHaveText(["Banque · Banque Populaire", "Caisse · Caisse ferme", "À payer plus tard (fournisseur)"]);
});

// T142 (SPEC-finance §9 "Cancelled records", FCX3): a quick expense cancelled after a confirmation; one dated in a month
// the owner locked is refused by the server, and /sync says why, in either language. Rules:
// finance/expense-corrections.int.test.ts, finance/period-lock.int.test.ts.
test("a quick expense is cancelled; one in a locked month is refused and /sync says why", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Annulations");
  await scopeRemembered(page);
  const box = crypto.randomUUID();
  const expense = (day: string, category: string, amountCentimes: string) => ({
    type: "finance.recordExpense",
    payload: { id: crypto.randomUUID(), day, category, amountCentimes, paidFrom: "cash", treasuryId: box, note: null, batchId: null, serviceMonth: null },
  });
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: box, kind: "cash", name: "Caisse ferme" } },
    expense(farmDaysAgo(0), "electricity", "120000"),
    expense(farmDaysAgo(0), "water", "30000"),
    expense(farmDaysAgo(45), "insurance", "50000"),
  ]);
  const server = async () =>
    await query<{ category: string }>(`SELECT x.category FROM "Expense" x WHERE x."organizationId" = ${orgOf} ORDER BY x.category`, [e164]);

  await page.goto("/fr/expenses");
  const recent = page.getByRole("list", { name: "Dernières dépenses" });
  page.on("dialog", (d) => void d.accept());
  await recent.getByRole("button", { name: /^Annuler la dépense : Eau/ }).click();
  await expect(recent.getByRole("button", { name: /^Annuler la dépense : Eau/ })).toHaveCount(0);
  await outboxEmpty(page);
  await expect.poll(server).toEqual([{ category: "electricity" }, { category: "insurance" }]);

  // The older expense's month locked, as « Clôturer le mois » on /books does: its cancellation comes back refused.
  await query(
    `INSERT INTO "LockedPeriod" ("organizationId", "legalEntityId", month, "lockedBy") SELECT l."organizationId", l.id, $2, m."userId" FROM "LegalEntity" l
     JOIN "Membership" m ON m."organizationId" = l."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
    [e164, farmDaysAgo(45).slice(0, 7)],
  );
  await recent.getByRole("button", { name: /^Annuler la dépense : Assurance/ }).click();
  await outboxEmpty(page);
  await page.goto("/fr/sync");
  await expect(page.getByRole("heading", { name: "À vérifier" })).toBeVisible();
  await expect(page.getByText("Cette période est clôturée : aucune écriture ne peut y être ajoutée.")).toBeVisible();
  await expect(page.getByText(/^Dernière synchronisation : .*\d/)).toBeVisible(); // SPEC X1: the last sync, not « Pas encore synchronisé »
  await page.goto("/ar/sync");
  await expect(page.getByText("هذه الفترة مغلقة: لا يمكن إضافة أي قيد إليها.")).toBeVisible();
  await expect.poll(server).toEqual([{ category: "electricity" }, { category: "insurance" }]);
});

// T142 (SPEC-finance FN7): a quick expense corrected in its row's form, on a phone. Rules: expense-corrections.int.test.ts.
// T144: the form once took its widest select's width (614 px), past the 412 px phone; the page sweep
// (no-overflow.spec.ts) opens no row's form, so this is its guard, in both directions.
test("a quick expense is corrected in its own form, on a phone", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des Corrections");
  await scopeRemembered(page);
  const box = crypto.randomUUID();
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: box, kind: "cash", name: "Caisse ferme" } },
    { type: "finance.recordExpense", payload: { id: crypto.randomUUID(), day: farmDaysAgo(0), category: "electricity", amountCentimes: "120000", paidFrom: "cash", treasuryId: box, note: null, batchId: null, serviceMonth: null } },
  ]);
  await page.goto("/fr/expenses");
  const recent = page.getByRole("list", { name: "Dernières dépenses" });
  await recent.getByRole("button", { name: /^Corriger la dépense : Électricité : 1.200,00\sDH/ }).click();
  const form = recent.getByRole("form", { name: /^Correction : Électricité/ });
  const width = page.viewportSize()!.width;
  expect(await form.evaluate((f) => f.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
  await form.getByLabel("Montant (DH)").fill("1350");
  await form.getByRole("button", { name: "Enregistrer la correction" }).click();
  await expect(recent.getByRole("listitem").filter({ hasText: "Électricité" })).toContainText(/1.350,00\sDH/);
  await outboxEmpty(page);
  const server = async () => await query<{ amount: string }>(`SELECT x."amountCentimes"::text AS amount FROM "Expense" x WHERE x."organizationId" = ${orgOf}`, [e164]);
  await expect.poll(server).toEqual([{ amount: "135000" }]);

  await page.goto("/ar/expenses"); // right to left: within the phone on its other edge too
  await page.getByRole("list", { name: "آخر المصاريف" }).getByRole("button", { name: /^تصحيح المصروف: / }).click();
  const rtl = await page.getByRole("form", { name: /^تصحيح: / }).evaluate((f) => f.getBoundingClientRect().toJSON());
  expect([rtl.left >= 0, rtl.right <= width]).toEqual([true, true]);
});
