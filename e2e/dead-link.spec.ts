import { expect, test } from "@playwright/test";
import { controlled, farmDaysAgo, farmWithBatch, ownerWithFarm, scopeRemembered } from "./auth";

// SPEC X1: on a connected-but-dead link (one bar of 3G, a saturated tower), pages and RSC fetches give up after 5 s and
// reach the offline shells (src/sw.ts). /api/* keeps waiting: a sync pull can take longer than that on 3G.
test("on a dead link, the tabs reach their offline shells and a slow sync still lands", async ({ page, context }) => {
  test.setTimeout(120_000);
  await ownerWithFarm(page, "Élevage Lent");
  await scopeRemembered(page);
  await farmWithBatch(page, "ross-308", farmDaysAgo(3));
  await page.goto("/fr/batches"); // online, the batch comes onto the phone
  await expect(page.getByRole("img", { name: /Jour 3 de la bande/ })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined)); // shells precached
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  // The worker keeps navigation preload off: a preload request would bypass context.route and reach the server.
  expect(await page.evaluate(() => navigator.serviceWorker.ready.then((r) => r.navigationPreload.getState()))).toMatchObject({ enabled: false });

  // Every request but /api/* stalls 30 s; /api/* answers after 7 s, past the pages' 5 s timeout.
  await context.route("**", async (route) => {
    const api = new URL(route.request().url()).pathname.startsWith("/api/");
    await new Promise((r) => setTimeout(r, api ? 7_000 : 30_000));
    await route.continue().catch(() => {}); // the page may be gone by then
  });

  // Aujourd'hui: the RSC fetch for /fr/dashboard times out (5 s), Next reloads the page, and the worker answers that
  // reload with the /fr/today shell after 1 s more (not 5): the farm's name, not the dashboard's organisation name.
  // ~6.5-8 s measured on a loaded dev machine; two 5 s waits would take more than 10 s.
  const nav = page.getByRole("navigation");
  let start = Date.now();
  await nav.getByRole("link", { name: "Aujourd’hui" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ferme Atlas" })).toBeVisible({ timeout: 9_000 });
  await expect(page.getByRole("link", { name: /Saisie du jour · Bâtiment 1/ })).toBeVisible();
  expect(Date.now() - start).toBeLessThan(9_000);

  // Bandes: the RSC fetch fails, and the full load is the precached /fr/batches shell.
  start = Date.now();
  await nav.getByRole("link", { name: "Bandes", exact: true }).click();
  await expect(page.getByRole("img", { name: /Jour 3 de la bande/ })).toBeVisible({ timeout: 7_000 });
  await expect(page).toHaveURL(/\/fr\/batches$/);
  expect(Date.now() - start).toBeLessThan(7_000);

  // A sync pull slower than 5 s still gets its answer.
  const pull = await page.evaluate(async () => {
    const scope = await new Promise<{ userId: string; organizationId: string }>((resolve) => {
      const req = indexedDB.open("poultry-device");
      req.onsuccess = () => {
        const get = req.result.transaction("session").objectStore("session").get("current");
        get.onsuccess = () => resolve(get.result.scope);
      };
    });
    const began = performance.now();
    const res = await fetch("/api/sync/pull?since=0", { headers: { "x-sync-scope": `${scope.userId}:${scope.organizationId}` } });
    return { status: res.status, ms: performance.now() - began };
  });
  expect(pull.status).toBe(200);
  expect(pull.ms).toBeGreaterThan(6_500);
});

// A background prefetch (Next-Router-Prefetch) that times out says nothing about the tap that follows: only a real
// navigation's RSC fetch opens the 1 s window, or one slow prefetch sends the next taps to the offline shells for 10 s.
test("a slow prefetch doesn't send the next tap to the offline shells", async ({ page, context }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage Patient");
  await scopeRemembered(page);
  await controlled(page);
  await page.getByRole("navigation").getByRole("link", { name: "Plus", exact: true }).click();
  await expect(page).toHaveURL(/\/fr\/more$/);

  // Prefetches answer after 6 s, past the worker's 5 s; a tap's own fetches after 2.5 s, within 5 s but not 1 s.
  let prefetched = () => {};
  const prefetch = new Promise<void>((resolve) => (prefetched = resolve));
  await context.route("**", async (route) => {
    const req = route.request();
    if (new URL(req.url()).pathname.startsWith("/_next/")) return route.continue();
    const isPrefetch = Boolean(req.headers()["next-router-prefetch"]);
    if (isPrefetch) prefetched();
    await new Promise((r) => setTimeout(r, isPrefetch ? 6_000 : 2_500));
    await route.continue().catch(() => {}); // the page may be gone by then
  });
  await page.reload(); // the precached « Plus » shell, whose links prefetch again
  await prefetch;
  await page.waitForTimeout(6_000); // the worker gave up on the prefetches

  await page.getByRole("navigation").getByRole("link", { name: "Aujourd’hui" }).click();
  await expect(page).toHaveURL(/\/fr\/dashboard$/, { timeout: 15_000 });
  // The dashboard, online, named after the organisation; not its offline twin /today.
  await expect(page.getByRole("heading", { level: 1, name: "Élevage Patient" })).toBeVisible({ timeout: 15_000 });
});
