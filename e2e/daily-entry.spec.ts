import { expect, test } from "@playwright/test";
import { batchTab, controlled, farmDaysAgo, farmWithBatch, outboxEmpty, ownerWithFarm, query, queuedWrites, scopeRemembered } from "./auth";

// T16 acceptance (browser part): the daily entry offline, its feed as one consumption movement, edited not duplicated.
// The two-phones merge is tested on the server (src/modules/flock/daily-entries.int.test.ts). "Under 60 s" is timed
// by hand with testers.
test("the day's entry works offline; its feed lowers stock once, and editing the kg updates it", async ({ page, context }) => {
  test.setTimeout(90_000);
  const e164 = await ownerWithFarm(page, "Élevage du Jour");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);

  await page.goto("/fr/stock");
  await expect(page.getByText(/En stock : 1.000.kg/)).toBeVisible(); // pulled: the phone has the stock, then precache
  await page.goto("/fr/batches");
  await controlled(page);
  await expect(page.getByRole("link", { name: "Saisir le jour" })).toBeVisible();

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await page.getByRole("link", { name: "Saisir le jour" }).click();
  await page.getByLabel("Morts", { exact: true }).fill("3");
  await page.getByRole("radio", { name: "Chaleur" }).check(); // tasks/plan-ui.md U3: cause chips
  await page.getByLabel("Mortalité exceptionnelle (épidémie, accident)").check(); // T142 (SPEC-finance FC4): the owner's flag
  await page.getByLabel("Aliment consommé (kg)", { exact: true }).fill("85");
  await page.getByLabel("Eau (litres, facultatif)", { exact: true }).fill("150");
  await page.getByRole("button", { name: "Enregistrer la journée" }).click();
  await expect(page.getByRole("status")).toHaveText("Enregistré sur ce téléphone. L’envoi se fait dès qu’il y a du réseau.");
  await expect(page.getByText(/Oiseaux présents : 997/)).toBeVisible();

  await page.getByLabel("Aliment consommé (kg)", { exact: true }).fill("90"); // the same day, corrected
  const queued = await queuedWrites(page);
  await page.getByRole("button", { name: "Enregistrer la journée" }).click();
  // The status already shows the first save: wait for the second one to be queued before leaving the page.
  await expect.poll(() => queuedWrites(page)).toBe(queued + 1);
  await page.goto("/fr/stock");
  await expect(page.getByText(/En stock : 910.kg/)).toBeVisible(); // 1 000 − 90, not − 85 − 90

  await context.unroute("**");
  await context.setOffline(false);
  await outboxEmpty(page);
  const server = async () =>
    await query<{ dead: number; exceptional: boolean; feed: number; movements: number; quantity: number }>(
      `SELECT d.dead, d."deathExceptional" AS exceptional, d."feedGrams" AS feed,
              (SELECT count(*)::int FROM "StockMovement" s WHERE s.kind = 'consumption' AND s."organizationId" = d."organizationId") AS movements,
              (SELECT s.quantity FROM "StockMovement" s WHERE s.id = d.id) AS quantity
       FROM "DailyEntry" d JOIN "Membership" m ON m."organizationId" = d."organizationId"
       JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(server).toEqual([{ dead: 3, exceptional: true, feed: 90_000, movements: 1, quantity: -90_000 }]);

  // T142 (SPEC-m3 B14): the day's water over its feed, 150 L ÷ 90 kg.
  await page.goto(`/fr/batches?tab=indicateurs#${ids.batch}`);
  await expect(page.locator("dl > div").filter({ hasText: "Eau / aliment" })).toContainText("1,7");
});

test("the day's entry in Arabic, right to left", async ({ page }) => {
  test.setTimeout(60_000);
  const e164 = await ownerWithFarm(page, "ضيعة اليوم");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await page.goto("/ar/batches");
  await page.getByRole("link", { name: "تسجيل اليوم" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.getByLabel("النافق", { exact: true }).fill("2");
  await page.getByRole("radio", { name: "مرض" }).check(); // T142 (SPEC B2): the cause and the culls are kept
  await page.getByLabel("العلف", { exact: true }).selectOption({ label: "بدون علف هذا اليوم" });
  await page.getByLabel("المستبعد", { exact: true }).fill("999"); // 2 + 999 > 1 000 birds
  await page.getByRole("button", { name: "حفظ اليوم" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "عدد النافق والمستبعد أكبر من عدد الطيور في الدفعة." })).toBeVisible();
  await page.getByLabel("المستبعد", { exact: true }).fill("3");
  await page.getByRole("button", { name: "حفظ اليوم" }).click();
  await expect(page.getByText(/الطيور الموجودة: 995/)).toBeVisible();
  await batchTab(page, "الصحة");
  await page.getByText("الأمراض الواجب التصريح بها", { exact: true }).click(); // V1, in Arabic
  await expect(page.getByText("مرض الجمبورو", { exact: true })).toBeVisible();
  await expect(page.getByText("الظهير بمثابة قانون رقم 1-75-292، الفصلان 1 و3؛ القرارات رقم 3308-17 و2466-17 و2836-17، المادة 1", { exact: true })).toBeVisible();
  await outboxEmpty(page);
  const day = async () =>
    await query<{ dead: number; deathCause: string; culled: number }>(
      `SELECT d.dead, d."deathCause", d.culled FROM "DailyEntry" d JOIN "Membership" m ON m."organizationId" = d."organizationId" JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1`,
      [e164],
    );
  await expect.poll(day).toEqual([{ dead: 2, deathCause: "disease", culled: 3 }]);
});

// Review findings A and B: the day's save is said right under « Enregistrer la journée » (in view on a phone, not at the
// top of the screen); no save's message follows the farmer to another batch; a failed save (a full phone's storage) is
// an alert, never dressed as « Enregistré ».
test("a save is said under its button, stays on its batch, and a failed save is an alert", async ({ page }) => {
  test.setTimeout(90_000);
  // QuotaExceededError on the phone's database writes, once the test says the storage is full
  await page.addInitScript(() => {
    for (const name of ["add", "put"] as const) {
      const real = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
        if ((window as { storageFull?: boolean }).storageFull) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return real.apply(this, args);
      };
    }
  });
  await ownerWithFarm(page, "Élevage du Retour");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await farmWithBatch(page);
  const saved = page.getByText("Enregistré sur ce téléphone. L’envoi se fait dès qu’il y a du réseau.");
  const save = page.getByRole("button", { name: "Enregistrer la journée" });
  const underSave = save.locator("xpath=following-sibling::*[1]");

  await page.goto("/fr/batches");
  const open = page.getByRole("link", { name: "Saisir le jour" });
  await expect(open).toHaveCount(2);
  await open.first().click();
  await page.getByLabel("Morts", { exact: true }).fill("1");
  await save.click();
  await expect(underSave).toHaveAttribute("role", "status");
  await expect(underSave).toHaveText("Enregistré sur ce téléphone. L’envoi se fait dès qu’il y a du réseau.");
  await expect(underSave).toBeInViewport();
  // the batch's other forms still say it through the page's message
  await page.getByLabel("Poids des oiseaux (kg), séparés par des espaces").fill("0,040 0,045 0,042");
  await page.getByRole("button", { name: "Enregistrer la pesée" }).click();
  await expect(saved).toHaveCount(2);

  await page.getByRole("link", { name: "Toutes les bandes" }).click();
  await expect(open).toHaveCount(2);
  await expect(saved).toHaveCount(0);
  await open.nth(1).click();
  await expect(save).toBeVisible();
  await expect(saved).toHaveCount(0);

  await page.evaluate(() => ((window as { storageFull?: boolean }).storageFull = true));
  await page.getByLabel("Morts", { exact: true }).fill("2");
  await save.click();
  await expect(underSave).toHaveAttribute("role", "alert");
  await expect(underSave).toHaveText("Impossible d’enregistrer : la mémoire du téléphone est peut-être pleine.");
  await expect(saved).toHaveCount(0);
});

// Owner feedback: the stepper's focus ring goes round the whole − value + control, as on a field (WCAG 2.4.7); on the
// input alone it cut through the − and + buttons. Each button keeps its own ring. Phone and wide screens.
test("the stepper shows its focus ring round the whole control, and each button its own", async ({ page }) => {
  test.setTimeout(60_000);
  await ownerWithFarm(page, "Élevage du Focus");
  await scopeRemembered(page);
  await farmWithBatch(page);
  await page.goto("/fr/batches");
  await page.getByRole("link", { name: "Saisir le jour" }).click();
  const dead = page.getByLabel("Morts", { exact: true });
  const control = dead.locator("xpath=.."); // the − value + box
  const ring = (el: Element) => {
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: s.outlineWidth, border: s.borderTopColor };
  };
  for (const size of [{ width: 412, height: 915 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await dead.click();
    expect(await dead.evaluate(ring)).toMatchObject({ style: "none" });
    expect(await control.evaluate(ring)).toEqual({ style: "solid", width: "3px", border: "rgb(36, 33, 28)" }); // ink
    await page.keyboard.press("Tab"); // to « + »
    const plus = page.getByRole("button", { name: "Plus 1 · Morts" });
    await expect(plus).toBeFocused();
    expect(await plus.evaluate(ring)).toMatchObject({ style: "solid", width: "3px" });
    expect(await control.evaluate(ring)).toMatchObject({ style: "none" });
  }
});

// Mobile review: « N saisies manquantes » opened today. It opens the oldest one, the date the task names.
test("« N saisies manquantes » opens the oldest missing day", async ({ page }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage des Jours");
  await scopeRemembered(page);
  await farmWithBatch(page, "ross-308", farmDaysAgo(3)); // days 1 and 2 not entered (the placement day isn't due)
  await page.goto("/fr/dashboard");
  await page.getByRole("link", { name: /2 saisies manquantes, dès le/ }).click();
  await expect(page.getByLabel("Jour", { exact: true })).toHaveValue(farmDaysAgo(2));
  await expect(page).toHaveURL(new RegExp(`day=${farmDaysAgo(2)}`));
});

// Mobile review: typed values were lost when the date changed, and when Android killed the app behind WhatsApp.
test("typed values survive a reload until saved; changing the date with unsaved values asks first", async ({ page }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage du Brouillon");
  await scopeRemembered(page);
  await farmWithBatch(page, "ross-308", farmDaysAgo(2));
  await page.goto("/fr/batches");
  await page.getByRole("link", { name: "Saisir le jour" }).click();
  const dead = page.getByLabel("Morts", { exact: true });
  const note = page.getByLabel("Note (facultatif)", { exact: true });
  const date = page.getByLabel("Jour", { exact: true });
  await dead.fill("4");
  await note.fill("toux légère");

  // Android kills the app while WhatsApp is open: the page loads again.
  await page.reload();
  await expect(page.getByText("Brouillon restauré : ces valeurs ne sont pas encore enregistrées.")).toBeVisible();
  await expect(dead).toHaveValue("4");
  await expect(note).toHaveValue("toux légère");

  // Another date with unsaved values: asked first; « Continuer la saisie » keeps the day and what was typed.
  await date.fill(farmDaysAgo(1));
  await expect(page.getByRole("alert").filter({ hasText: "Abandonner les modifications ?" })).toBeVisible();
  await page.getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(date).toHaveValue(farmDaysAgo(0));
  await expect(dead).toHaveValue("4");

  // Saved: the draft goes; a reload shows the saved day, without the note.
  await page.getByRole("button", { name: "Enregistrer la journée" }).click();
  await expect(page.getByText("Enregistré sur ce téléphone. L’envoi se fait dès qu’il y a du réseau.")).toBeVisible();
  await expect(page.getByText(/^Brouillon restauré/)).toHaveCount(0);
  await page.reload();
  await expect(dead).toHaveValue("4");
  await expect(page.getByText(/^Brouillon restauré/)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("dayDraft:")))).toEqual([]);

  // Typed again, then « Abandonner »: the other date opens empty, and nothing typed is kept for today.
  await dead.fill("6");
  await date.fill(farmDaysAgo(1));
  await page.getByRole("button", { name: "Abandonner" }).click();
  await expect(date).toHaveValue(farmDaysAgo(1));
  await expect(dead).toHaveValue("");
  await date.fill(farmDaysAgo(0)); // nothing typed on that day: no question
  await expect(dead).toHaveValue("4");
});
