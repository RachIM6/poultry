import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, login, outboxEmpty, ownerWithFarm, pushAs, query, randomMobile, scopeRemembered, inviteCode } from "./auth";

// T75 (SPEC-m4 WF9): the worker checks in offline on /tasks; after sync the owner sees "P" today in the /staff grid.
test("a worker checks in offline and the owner sees them present after sync", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await ownerWithFarm(page, "Élevage de la Présence");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);

  const phone = randomMobile();
  await page.goto("/fr/settings/members");
  await page.getByRole("button", { name: "Inviter un membre" }).click(); // the invite form is in a sheet
  await page.getByLabel("Numéro de téléphone").fill(phone);
  await page.getByLabel("Rôle", { exact: true }).selectOption("worker");
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  await expect(page.getByText("Invitation enregistrée.")).toBeVisible();
  const code = await inviteCode(page);
  const workerContext = await browser.newContext({ ...test.info().project.use });
  const worker = await workerContext.newPage();
  await login(worker, "fr", phone, code);
  await expect(worker).toHaveURL(/\/fr\/dashboard$/);
  await scopeRemembered(worker);

  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { id: crypto.randomUUID(), farmId: ids.farm, name: "Said A.", job: "worker", phone, housedOnFarm: true, startedOn: farmDaysAgo(30), leftOn: null, dailyWageCentimes: "13846", cnssNumber: null, houseIds: [ids.house] } },
  ]);

  await worker.goto("/fr/tasks");
  await controlled(worker);
  await expect(worker.getByText("Bonjour Said A.")).toBeVisible();
  await workerContext.setOffline(true);
  await workerContext.route("**", (route) => route.abort("internetdisconnected"));
  await worker.getByRole("button", { name: "Je suis arrivé" }).click();
  await expect(worker.getByText(/^Arrivé à \d\d:\d\d$/)).toBeVisible();
  await worker.reload(); // offline: kept on the phone
  await expect(worker.getByText(/^Arrivé à \d\d:\d\d$/)).toBeVisible();
  await workerContext.unroute("**");
  await workerContext.setOffline(false);

  await page.goto("/fr/staff?tab=presence");
  const today = Number(farmDaysAgo(0).slice(8));
  const row = page.getByRole("region", { name: "Présence" }).getByRole("row", { name: /Said A\./ });
  await expect(async () => {
    await page.reload(); // until the check-in has reached the server and this phone
    await expect(row.getByRole("cell").nth(today - 1)).toHaveText("P", { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await workerContext.close();
});

// T145 (SPEC-m4 WF12): once the owner has validated the month's pay, a worker's own check-in and the owner's attendance
// change of that month are refused by the server, and /sync says why to each, in French and in Arabic; nothing is
// stored. Rules: workforce/attendance.int.test.ts, pay.int.test.ts.
test("after the month's pay is validated, a check-in and an attendance change are refused and /sync says why", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const e164 = await ownerWithFarm(page, "Élevage de la Paie Close");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);
  const phone = randomMobile();
  await page.goto("/fr/settings/members");
  await page.getByRole("button", { name: "Inviter un membre" }).click();
  await page.getByLabel("Numéro de téléphone").fill(phone);
  await page.getByLabel("Rôle", { exact: true }).selectOption("worker");
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  const code = await inviteCode(page);
  const workerContext = await browser.newContext({ ...test.info().project.use });
  const worker = await workerContext.newPage();
  await login(worker, "fr", phone, code);
  await expect(worker).toHaveURL(/\/fr\/dashboard$/);
  await scopeRemembered(worker);
  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { id: crypto.randomUUID(), farmId: ids.farm, name: "Said A.", job: "worker", phone, housedOnFarm: true, startedOn: farmDaysAgo(30), leftOn: null, dailyWageCentimes: "13846", cnssNumber: null, houseIds: [ids.house] } },
  ]);
  const month = farmDaysAgo(0).slice(0, 7);
  const monthName = new Intl.DateTimeFormat("fr", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  await page.goto("/fr/staff?tab=pay");
  await page.getByRole("button", { name: `Valider la paie de ${monthName}` }).click();
  await expect(page.getByRole("region", { name: "Paie" })).toContainText("Paie validée le");
  await outboxEmpty(page);
  const attendance = async () =>
    await query<{ n: number }>(`SELECT count(*)::int AS n FROM "Attendance" a WHERE a."organizationId" = (SELECT m."organizationId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u."phoneNumber" = $1)`, [e164]);
  await expect.poll(async () => (await query(`SELECT 1 FROM "PayMonth" p WHERE p."farmId" = $1 AND p.month = $2`, [ids.farm, month])).length).toBe(1);

  // B10: the worker's own check-in, today, in the validated month.
  await worker.goto("/fr/tasks");
  await expect(worker.getByText("Bonjour Said A.")).toBeVisible();
  await worker.getByRole("button", { name: "Je suis arrivé" }).click();
  await outboxEmpty(worker);
  await worker.goto("/fr/sync");
  await expect(worker.getByRole("heading", { name: "À vérifier" })).toBeVisible();
  await expect(worker.getByText("La paie de ce mois est validée : ses présences et ses avances ne changent plus.")).toBeVisible();
  await workerContext.close();

  // C19: the owner marks him absent today, from the attendance form.
  await page.goto("/fr/staff?tab=presence");
  const form = page.getByRole("form", { name: "Modifier la présence" });
  await form.getByLabel("Présence", { exact: true }).selectOption({ label: "Absent" });
  await form.getByRole("button", { name: "Enregistrer la présence" }).click();
  await outboxEmpty(page);
  await page.goto("/ar/sync");
  await expect(page.getByText("تمت المصادقة على أجور هذا الشهر: لا يتغير حضوره ولا تسبيقاته.")).toBeVisible();
  expect(await attendance()).toEqual([{ n: 0 }]);
});
