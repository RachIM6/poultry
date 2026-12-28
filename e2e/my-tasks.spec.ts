import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, login, outboxEmpty, ownerWithFarm, pulled, pushAs, query, randomMobile, scopeRemembered, inviteCode } from "./auth";

// T73 (SPEC-m4 WF6, WF8): a worker linked to an employee sees only their tasks, ticks one offline, and it syncs once.
test("a worker sees their own tasks, ticks one offline, and the tick reaches the server once", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await ownerWithFarm(page, "Élevage de Said");
  await scopeRemembered(page);
  const ids = await farmWithBatch(page);

  // The owner invites the worker, who signs in once (the invitation becomes a membership).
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
  const e164 = await login(worker, "fr", phone, code);
  await expect(worker).toHaveURL(/\/fr\/dashboard$/);
  await scopeRemembered(worker);

  // Said looks after Bâtiment 1; the guard's round is Hamid's.
  const [said, hamid] = [crypto.randomUUID(), crypto.randomUUID()];
  const employee = { farmId: ids.farm, job: "worker", housedOnFarm: true, startedOn: farmDaysAgo(30), leftOn: null, dailyWageCentimes: "13846", cnssNumber: null };
  const routine = { farmId: ids.farm, everyDays: 1, startOn: farmDaysAgo(1), fromAge: null, stopOn: null };
  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { ...employee, id: said, name: "Said A.", phone, houseIds: [ids.house] } },
    { type: "workforce.createEmployee", payload: { ...employee, id: hamid, name: "Hamid M.", phone: null, houseIds: [] } },
    { type: "workforce.saveRoutine", payload: { ...routine, id: crypto.randomUUID(), houseId: ids.house, employeeId: null, title: "Contrôle des abreuvoirs", time: "07:30" } },
    { type: "workforce.saveRoutine", payload: { ...routine, id: crypto.randomUUID(), houseId: null, employeeId: hamid, title: "Ronde du gardien", time: "22:00" } },
  ]);

  await worker.goto("/fr/tasks");
  await controlled(worker);
  await expect(worker.getByText("Bonjour Said A.")).toBeVisible();
  const list = worker.getByRole("list", { name: "Tâches d’aujourd’hui" }).getByRole("listitem");
  await expect(list).toHaveText([/Saisie du jour · Bâtiment 1/, /07:30\s*Contrôle des abreuvoirs · Bâtiment 1/]); // not Hamid's round
  const progress = worker.getByRole("region", { name: "Avancement du jour" });
  await expect(progress).toContainText("0 faites sur 2");

  await workerContext.setOffline(true);
  await workerContext.route("**", (route) => route.abort("internetdisconnected"));
  const tick = worker.getByRole("button", { name: "Faite : Contrôle des abreuvoirs · Bâtiment 1" });
  await tick.click();
  await expect(tick).toHaveAttribute("aria-pressed", "true");
  await expect(progress).toContainText("1 faites sur 2");
  const reload = await worker.reload(); // still offline: the shell and the data come from the phone
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(progress).toContainText("1 faites sur 2");

  await workerContext.unroute("**");
  await workerContext.setOffline(false);
  await outboxEmpty(worker);
  const server = () => query<{ n: number }>(`SELECT count(*)::int AS n FROM "TaskDone" d JOIN "User" u ON u.id = d."byUserId" WHERE u."phoneNumber" = $1`, [e164]);
  await expect.poll(server).toEqual([{ n: 1 }]);

  // T142 (SPEC-m4 WF6): ticked by mistake, unticked the same day; the server drops the tick.
  await tick.click();
  await expect(tick).toHaveAttribute("aria-pressed", "false");
  await expect(progress).toContainText("0 faites sur 2");
  await outboxEmpty(worker);
  await expect.poll(server).toEqual([{ n: 0 }]);

  // T142 (SPEC-m2-compliance CQ8): the notifiable-disease card is on the batch screen for a worker too.
  await worker.goto(`/fr/batches?tab=sante#${ids.batch}`);
  await worker.getByText("Maladies à déclaration obligatoire", { exact: true }).click();
  await expect(worker.getByText("Maladie de Newcastle", { exact: true })).toBeVisible();
  await workerContext.close();
});

// T133: the worker's own tasks of the day on the home itself, ticked there offline; none, no section.
test("a worker ticks their own task on the home offline, and the tasks screen shows it done once synced", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await ownerWithFarm(page, "Élevage de l’Accueil");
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
  const e164 = await login(worker, "fr", phone, code);
  await expect(worker).toHaveURL(/\/fr\/dashboard$/);
  await scopeRemembered(worker);

  // Said is staff with no task of his own yet: the guard's round is Hamid's, the day's entry is no tick.
  const [said, hamid, round, water] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const employee = { farmId: ids.farm, job: "worker", housedOnFarm: true, startedOn: farmDaysAgo(30), leftOn: null, dailyWageCentimes: "13846", cnssNumber: null };
  const routine = { farmId: ids.farm, everyDays: 1, startOn: farmDaysAgo(1), fromAge: null, stopOn: null };
  await pushAs(page, [
    { type: "workforce.createEmployee", payload: { ...employee, id: said, name: "Said A.", phone, houseIds: [ids.house] } },
    { type: "workforce.createEmployee", payload: { ...employee, id: hamid, name: "Hamid M.", phone: null, houseIds: [] } },
    { type: "workforce.saveRoutine", payload: { ...routine, id: round, houseId: null, employeeId: hamid, title: "Ronde du gardien", time: "22:00" } },
  ]);
  await worker.reload();
  await pulled(worker, [`employee:${said}`, `routine:${round}`]);
  await expect(worker.getByRole("link", { name: /Saisie du jour · Bâtiment 1/ })).toBeVisible();
  const mine = worker.getByRole("region", { name: "Mes tâches du jour" });
  await expect(mine).toHaveCount(0);

  await pushAs(page, [{ type: "workforce.saveRoutine", payload: { ...routine, id: water, houseId: ids.house, employeeId: null, title: "Contrôle des abreuvoirs", time: "07:30" } }]);
  await worker.reload();
  await pulled(worker, [`routine:${water}`]);
  await controlled(worker);
  await expect(mine.getByRole("listitem")).toHaveText([/07:30\s*Contrôle des abreuvoirs · Bâtiment 1/]); // not Hamid's round, no entry twice
  await expect(mine.getByRole("link", { name: "Tout voir" })).toHaveAttribute("href", "/fr/tasks");

  await workerContext.setOffline(true);
  await workerContext.route("**", (route) => route.abort("internetdisconnected"));
  const tick = mine.getByRole("button", { name: "Faite : Contrôle des abreuvoirs · Bâtiment 1" });
  await tick.click();
  await expect(tick).toHaveAttribute("aria-pressed", "true");
  await expect(mine.getByText("Enregistré")).toBeVisible();
  const reload = await worker.reload(); // still offline: the service worker answers the home with /today
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(tick).toHaveAttribute("aria-pressed", "true");

  await workerContext.unroute("**");
  await workerContext.setOffline(false);
  await outboxEmpty(worker);
  const server = () => query<{ n: number }>(`SELECT count(*)::int AS n FROM "TaskDone" d JOIN "User" u ON u.id = d."byUserId" WHERE u."phoneNumber" = $1`, [e164]);
  await expect.poll(server).toEqual([{ n: 1 }]);

  await worker.goto("/fr/tasks"); // online again: a second sync, and the tasks screen shows the tick
  await expect(worker.getByRole("button", { name: "Faite : Contrôle des abreuvoirs · Bâtiment 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(worker.getByRole("region", { name: "Avancement du jour" })).toContainText("1 faites sur 2");
  await outboxEmpty(worker);
  expect(await server()).toEqual([{ n: 1 }]);
  await workerContext.close();
});
