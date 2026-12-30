import { expect, test, type Locator } from "@playwright/test";
import { farmDaysAgo, ownerWithFarm, pushAs, query, scopeRemembered } from "./auth";

const orgOf = `(SELECT m."organizationId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1)`;

// tasks/plan-ui-cleanup.md batch 4: « États de synthèse » is the closing's step 3, its parts as tabs on screen, every part
// on paper. The figures themselves: src/modules/finance/statements.int.test.ts.
test("the statements show one part per tab, keep the year across the closing's steps, and print every part", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage des États");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await scopeRemembered(page);
  const box = crypto.randomUUID();
  await pushAs(page, [
    { type: "finance.createTreasuryAccount", payload: { id: box, kind: "cash", name: "Caisse" } },
    { type: "finance.recordExpense", payload: { id: crypto.randomUUID(), day: farmDaysAgo(0), category: "water", amountCentimes: "45000", paidFrom: "cash", treasuryId: box, note: null, batchId: null, serviceMonth: null } },
  ]);
  const year = farmDaysAgo(0).slice(0, 4);

  await page.goto(`/fr/closing/statements?year=${year}`);
  const steps = page.getByRole("navigation", { name: "Clôture de l’exercice" });
  await expect(steps.getByRole("link", { name: "3 États de synthèse" })).toHaveAttribute("aria-current", "page");
  await expect(steps.getByRole("link", { name: "1 Inventaire" })).toHaveAttribute("href", `/fr/closing/count?year=${year}`);
  await expect(steps.getByRole("link", { name: "2 Écritures de clôture" })).toHaveAttribute("href", `/fr/closing?year=${year}`);

  // One part at a time on screen, the first by default.
  const parts = page.getByRole("navigation", { name: "Parties des états" });
  const actif = page.getByRole("table", { name: "Actif", exact: true });
  const passif = page.getByRole("table", { name: "Passif", exact: true });
  const cpc = page.getByRole("heading", { name: "Compte de produits et charges (hors taxes)" });
  const etic = page.getByRole("heading", { name: "État des informations complémentaires" });
  await expect(parts.getByRole("link", { name: "Bilan actif" })).toHaveAttribute("aria-current", "page");
  await expect(actif).toBeVisible();
  for (const hidden of [passif, cpc, etic]) await expect(hidden).toBeHidden();
  await parts.getByRole("link", { name: "Produits et charges" }).click();
  await expect(page).toHaveURL(new RegExp(`/fr/closing/statements\\?year=${year}&tab=cpc$`));
  await expect(cpc).toBeVisible();
  await expect(actif).toBeHidden();
  await expect(page.getByText("PROJET", { exact: true })).toBeVisible(); // the draft's watermark on every part

  // Lines with nothing in them wait behind « Afficher les lignes vides » on screen.
  await parts.getByRole("link", { name: "Bilan actif" }).click();
  await expect(actif).toBeVisible();
  const shown = await actif.getByRole("row").count();
  await page.getByRole("link", { name: "Afficher les lignes vides" }).click();
  await expect(page).toHaveURL(/empty=1/);
  await expect.poll(() => actif.getByRole("row").count()).toBeGreaterThan(shown);
  await page.getByRole("link", { name: "Masquer les lignes vides" }).click();
  await expect.poll(() => actif.getByRole("row").count()).toBe(shown);

  // Paper: every part and every line, the watermark, no tabs, on A4.
  await page.emulateMedia({ media: "print" });
  for (const part of [actif, passif, cpc, etic]) await expect(part).toBeVisible();
  await expect.poll(() => actif.getByRole("row").count()).toBeGreaterThan(shown);
  await expect(page.getByText("PROJET", { exact: true })).toBeVisible();
  await expect(parts).toBeHidden();
  await expect(steps).toBeHidden();
  await page.pdf({ format: "A4", preferCSSPageSize: true, path: test.info().outputPath("statements-fr.pdf") });
  await page.emulateMedia({ media: "screen" });

  // The step tabs carry the year.
  await steps.getByRole("link", { name: "1 Inventaire" }).click();
  await expect(page).toHaveURL(new RegExp(`/fr/closing/count\\?year=${year}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Inventaire de fin d’exercice");
  await page.getByRole("navigation", { name: "Clôture de l’exercice" }).getByRole("link", { name: "2 Écritures de clôture" }).click();
  await expect(page).toHaveURL(new RegExp(`/fr/closing\\?year=${year}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Préparer la clôture");

  // An individual farmer's books have no statements: a plain note says why, the steps stay.
  await query(`UPDATE "LegalEntity" SET books = 'cash_book' WHERE "organizationId" = ${orgOf}`, [e164]);
  await page.goto(`/fr/closing?year=${year}`);
  await expect(page.getByText(/^Livre des recettes et dépenses : pas de bilan, donc pas d’écritures de clôture/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Comptabiliser les écritures de clôture" })).toHaveCount(0);
  await page.goto(`/fr/closing/statements?year=${year}`);
  await expect(page.getByText(/^Livre des recettes et dépenses : pas de bilan ni de compte de produits et charges/)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Clôture de l’exercice" })).toBeVisible();
});

// T148: on a phone the tab strips scroll sideways; the current tab is scrolled into the strip when the page loads, in
// French and in Arabic, without moving the page. The strip is src/components/tabs.tsx, shared by every tabbed screen.
test("the current part and step stay in view in their scrolling strips, in French and Arabic", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 375, height: 812 }); // the phone width the defect was seen at
  const e164 = await ownerWithFarm(page, "Élevage des onglets");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await scopeRemembered(page);
  const year = farmDaysAgo(0).slice(0, 4);
  const inView = async (strip: Locator, name: string) => {
    const tab = strip.getByRole("link", { name, exact: true });
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(async () => {
      const [s, b, width] = [(await strip.boundingBox())!, (await tab.boundingBox())!, page.viewportSize()!.width];
      const seen = `« ${name} » at ${Math.round(b.x)}–${Math.round(b.x + b.width)}, strip ${Math.round(s.x)}–${Math.round(s.x + s.width)}, viewport 0–${width}`;
      expect(b.x, seen).toBeGreaterThanOrEqual(Math.max(s.x, 0) - 1);
      expect(b.x + b.width, seen).toBeLessThanOrEqual(Math.min(s.x + s.width, width) + 1);
    }).toPass({ timeout: 5_000 });
  };
  for (const [lang, parts, tf, steps, third] of [
    ["fr", "Parties des états", "Tableau de financement", "Clôture de l’exercice", "3 États de synthèse"],
    ["ar", "أجزاء القوائم", "جدول التمويل", "إقفال السنة المالية", "3 القوائم التركيبية"],
  ] as const) {
    await page.goto(`/${lang}/closing/statements?year=${year}&model=normal&tab=tf`);
    await inView(page.getByRole("navigation", { name: parts }), tf);
    await inView(page.getByRole("navigation", { name: steps }), third);
    expect(await page.evaluate(() => window.scrollY)).toBe(0); // sideways only: the page did not move
  }
});

// T149: a strip swiped before the page's JS has run stays where it was when the page hydrates. T148's effect scrolled it
// back to the current tab, and a tap can itself trigger the hydration, so the tab moved between the tap's pointerdown and
// its click (e2e/books.spec.ts clicking « Produits et charges »). The JS is held back here so the swipe surely comes first.
test.describe(() => {
  test.use({ serviceWorkers: "block" }); // the chunks come from the network, where the route below holds them
  test("a strip swiped before the page hydrates stays where it was, in French and Arabic", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 375, height: 812 });
    const e164 = await ownerWithFarm(page, "Élevage du glissement");
    await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
    await scopeRemembered(page);
    const year = farmDaysAgo(0).slice(0, 4);
    for (const [lang, parts] of [["fr", "Parties des états"], ["ar", "أجزاء القوائم"]] as const) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/_next/static/**/*.js", async (route) => (await held, route.continue()));
      await page.goto(`/${lang}/closing/statements?year=${year}&model=normal`, { waitUntil: "commit" });
      const strip = page.getByRole("navigation", { name: parts });
      // Server-rendered at its start (0 in RTL too), the current part first; swiped to its far end.
      expect(await strip.evaluate((nav) => nav.scrollLeft)).toBe(0);
      const swiped = await strip.evaluate((nav) => ((nav.scrollLeft = getComputedStyle(nav).direction === "rtl" ? -nav.scrollWidth : nav.scrollWidth), nav.scrollLeft));
      expect(Math.abs(swiped)).toBeGreaterThan(0);
      release();
      // Hydrated (React has claimed the strip), then idle twice: its effects have run.
      await page.waitForFunction((label) => Object.keys(document.querySelector(`nav[aria-label="${label}"]`) ?? {}).some((k) => k.startsWith("__reactFiber")), parts);
      await page.evaluate(() => new Promise((idle) => requestIdleCallback(() => requestIdleCallback(idle))));
      expect(await strip.evaluate((nav) => nav.scrollLeft)).toBe(swiped);
      await page.unrouteAll();
    }
  });
});

// T134: the normal model strictly above 10 000 000,00 DH of revenue; under it the simplified one, and the normal one on
// request (PCA p. 18). The figures themselves: src/modules/finance/statements.int.test.ts and official-statements.test.ts.
test("the normal model shows above the revenue limit, and on request under it, in French and Arabic", async ({ page }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage du modèle normal");
  await query(`UPDATE "LegalEntity" SET books = 'ledger' WHERE "organizationId" = ${orgOf}`, [e164]);
  await scopeRemembered(page);
  const day = farmDaysAgo(0);
  const year = day.slice(0, 4);
  // A sale on credit, straight into the books (D 3421 / C 712121).
  const sale = (centimes: bigint) =>
    query(
      `WITH e AS (
         INSERT INTO "JournalEntry" (id, "organizationId", "legalEntityId", journal, day, label, "createdBy")
         SELECT gen_random_uuid(), le."organizationId", le.id, 'VT', $2::date, 'Vente', m."userId"
         FROM "LegalEntity" le JOIN "Membership" m ON m."organizationId" = le."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1
         RETURNING id, "organizationId")
       INSERT INTO "JournalLine" ("organizationId", "entryId", account, "debitCentimes", "creditCentimes")
       SELECT "organizationId", id, '3421', $3::bigint, 0 FROM e UNION ALL SELECT "organizationId", id, '712121', 0, $3::bigint FROM e`,
      [e164, day, centimes.toString()],
    );
  const parts = page.getByRole("navigation", { name: "Parties des états" });
  const actif = page.getByRole("table", { name: "Actif", exact: true });

  // Under the limit: the simplified model, the normal one a link away, and back.
  await sale(500_000n);
  await page.goto(`/fr/closing/statements?year=${year}`);
  await expect(page.getByText(/· Plan comptable agricole, modèle simplifié$/)).toBeVisible();
  await expect(parts.getByRole("link", { name: "Soldes de gestion" })).toHaveCount(0);
  await page.getByRole("link", { name: "Voir le modèle normal" }).click();
  await expect(page).toHaveURL(/model=normal/);
  await expect(page.getByText(/· Plan comptable agricole, modèle normal$/)).toBeVisible();
  await expect(actif.getByRole("row", { name: /^Total I \(A\+B\+C\+D\+E\)/ })).toBeVisible();
  await parts.getByRole("link", { name: "Soldes de gestion" }).click();
  await expect(page).toHaveURL(/tab=esg/);
  await expect(page).toHaveURL(/model=normal/); // the choice follows the parts
  await expect(page.getByRole("table", { name: "I. Tableau de formation des résultats (T.F.R.)" })).toBeVisible();
  await page.getByRole("link", { name: "Revenir au modèle simplifié" }).click();
  await expect(page).not.toHaveURL(/model=normal/);
  await expect(page.getByText(/· Plan comptable agricole, modèle simplifié$/)).toBeVisible();

  // One centime above 10 000 000,00 DH: the normal model, no choice, its bilan and CPC with their totals.
  await sale(1_000_000_001n - 500_000n);
  await page.goto(`/fr/closing/statements?year=${year}`);
  await expect(page.getByText(/le modèle normal s’applique\.$/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Voir le modèle normal" })).toHaveCount(0);
  await expect(page.getByText(/· Plan comptable agricole, modèle normal$/)).toBeVisible();
  await expect(actif.getByRole("row", { name: /^Total II \(F\+G\+H\+I\)/ })).toContainText(/10.000.000,01/);
  await expect(actif.getByRole("row", { name: /^Total général/ })).toContainText(/10.000.000,01/);
  await parts.getByRole("link", { name: "Produits et charges" }).click();
  await expect(page.getByRole("row", { name: /^Chiffre d’affaires/ })).toContainText(/10.000.000,01/);
  await expect(page.getByRole("row", { name: /^Résultat net \(total des produits − total des charges\)/ })).toContainText(/10.000.000,01/);

  // Arabic, right to left.
  await page.goto(`/ar/closing/statements?year=${year}`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByText(/المخطط المحاسبي الفلاحي، النموذج العادي$/)).toBeVisible();
});
