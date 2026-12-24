import { expect, test, type Route } from "@playwright/test";
import { farmWithBatch, login, ownerWithFarm, scopeRemembered } from "./auth";

// Mobile review: right after sign-in on a new phone, the screens said « Aucune bande » while the first download ran.
test("a new phone says its data is loading, or waits for the network, never « nothing yet », before the first pull", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const e164 = await ownerWithFarm(page, "Élevage Premier Chargement");
  await scopeRemembered(page);
  await farmWithBatch(page);

  // The same account on a second phone: an empty local store, its first pull held until the test lets it go. No service
  // worker: page.route doesn't see the requests a worker makes for its page.
  const phone = await browser.newContext({ ...test.info().project.use, serviceWorkers: "block" });
  const second = await phone.newPage();
  let release: (how: "abort" | "continue") => void = () => {};
  const gate = new Promise<"abort" | "continue">((resolve) => (release = resolve));
  const held = async (route: Route) => {
    const how = await gate;
    await (how === "abort" ? route.abort("internetdisconnected") : route.continue()).catch(() => {}); // a page left meanwhile
  };
  await second.route("**/api/sync/pull**", held);
  await login(second, "fr", e164);
  await second.waitForURL(/\/fr\/dashboard$/);
  await expect(second.getByText("Chargement de vos données sur ce téléphone…")).toBeVisible();
  await expect(second.getByText("Aucune ferme pour l’instant.")).toHaveCount(0);

  await scopeRemembered(second);
  // « Plus » needs only the role, not the data: its links don't wait for the pull.
  await second.goto("/fr/more");
  await expect(second.getByRole("main").getByRole("link", { name: "Mes exploitations" })).toBeVisible();
  await expect(second.getByText("Chargement de vos données sur ce téléphone…")).toHaveCount(0);

  await second.goto("/fr/batches");
  await expect(second.getByText("Chargement de vos données sur ce téléphone…")).toBeVisible();
  await expect(second.getByText("Aucune bande pour l’instant.")).toHaveCount(0);
  // A pull stuck for 10 s (a dead link, no service worker yet): the screen comes back under the note, usable.
  await expect(second.getByRole("heading", { level: 1, name: "Bandes" })).toBeVisible({ timeout: 15_000 });
  await expect(second.getByText("Chargement de vos données sur ce téléphone…")).toBeVisible();

  // The pull fails (no network): the note says the data comes once connected, and the screen shows under it, so its
  // forms still record offline.
  release("abort");
  await expect(second.getByText("Pas de réseau : vos données s’afficheront ici dès que le téléphone sera connecté.")).toBeVisible();
  await expect(second.getByRole("heading", { level: 1, name: "Bandes" })).toBeVisible();

  await second.unroute("**/api/sync/pull**", held);
  await second.reload();
  await expect(second.getByRole("link", { name: "Saisir le jour" })).toBeVisible(); // pulled: the batch is there
  await phone.close();
});
