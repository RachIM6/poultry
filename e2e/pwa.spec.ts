import { expect, test } from "@playwright/test";
import { controlled, ownerWithFarm, scopeRemembered } from "./auth";

test("after the first visit, the shell reloads offline", async ({ page, context }) => {
  await page.goto("/ar/today");
  // ready resolves once the worker is active, i.e. after the shell is precached.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  // setOffline alone doesn't cut the service worker's own fetches in Chromium; aborting every request does.
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  const reload = await page.reload();
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(page.getByText("سجّل الدخول لمزامنة هذا الهاتف.")).toBeVisible(); // the start screen, nobody signed in
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  // A page never opened online falls back to the offline page, in its own language.
  await page.goto("/fr/install");
  await expect(page.getByRole("heading", { name: "Pas de connexion" })).toBeVisible();
  await page.goto("/ar/install");
  await expect(page.getByRole("heading", { name: "لا يوجد اتصال" })).toBeVisible();
});

// Lighthouse 12 dropped its PWA/installable audit, and Page.getInstallabilityErrors returns [] even without a
// manifest. So: Chrome must find and parse our manifest cleanly, and the next test checks the install fields.
test("Chrome parses the manifest without errors", async ({ page }) => {
  await page.goto("/ar/login");
  const cdp = await page.context().newCDPSession(page);
  const { url, errors } = await cdp.send("Page.getAppManifest");
  expect(url).toMatch(/\/ar\/manifest\.webmanifest$/);
  expect(errors).toEqual([]);
});

test("each locale links its own manifest, starting on that locale", async ({ page, request }) => {
  await page.goto("/fr/login");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/fr/manifest.webmanifest");
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({ name: "DigiAtlas-VOLAILLE", short_name: "DigiAtlas", start_url: "/fr/dashboard", lang: "fr", dir: "ltr", display: "standalone" });
  // Chrome's install criteria: icons of 192 px and 512 px.
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  expect(manifest.icons.map((i: { purpose?: string }) => i.purpose)).toEqual(expect.arrayContaining(["maskable", "monochrome"]));
  // The long-press shortcuts open precached shells, in the manifest's language.
  expect(manifest.shortcuts.map((s: { name: string; url: string }) => [s.name, s.url])).toEqual([
    ["Bandes", "/fr/batches"],
    ["Stock", "/fr/stock"],
    ["Synchronisation", "/fr/sync"],
  ]);
  expect(manifest.screenshots.map((s: { form_factor: string }) => s.form_factor)).toEqual(["narrow", "wide"]);
  const images = [...manifest.icons, ...manifest.shortcuts.flatMap((s: { icons: unknown[] }) => s.icons), ...manifest.screenshots];
  for (const image of images) expect((await request.get(image.src)).ok()).toBe(true);
  const ar = await (await request.get("/ar/manifest.webmanifest")).json();
  expect(ar.shortcuts.map((s: { name: string; url: string }) => [s.name, s.url])).toEqual([
    ["الدفعات", "/ar/batches"],
    ["المخزون", "/ar/stock"],
    ["المزامنة", "/ar/sync"],
  ]);
});

// Browsers ask /favicon.ico on their own; the icons are cached a day instead of asked again on every load.
test("the favicon answers, and the icons are cached", async ({ page, request }) => {
  await page.goto("/fr/login");
  const icons = await page.locator('link[rel="icon"]').evaluateAll((links) => links.map((l) => [l.getAttribute("href"), l.getAttribute("type")]));
  expect(icons).toEqual([[expect.stringMatching(/^\/favicon\.ico\b/), "image/x-icon"], ["/icon.svg", "image/svg+xml"]]);
  expect((await request.get("/icon.svg")).ok()).toBe(true);
  const favicon = await request.get("/favicon.ico");
  expect(favicon.status()).toBe(200);
  expect(favicon.headers()["content-type"]).toBe("image/x-icon");
  for (const path of ["/favicon.ico", "/icons/icon-192.png", "/screenshots/narrow.png"]) {
    expect((await request.head(path)).headers()["cache-control"]).toBe("public, max-age=86400, stale-while-revalidate=604800");
  }
  // The worker script is never held: a new deploy must reach the phones.
  expect((await request.head("/serwist/sw.js")).headers()["cache-control"]).not.toContain("max-age=86400");
});

// The installed app starts on /dashboard; offline (SPEC X1) the worker answers it with /today, which has a way in when
// nobody has signed in yet.
test("the start screen opens offline and leads a new phone to the login", async ({ page, context }) => {
  await page.goto("/fr/login");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await page.goto("/fr/dashboard");
  await expect(page.getByText("Connectez-vous pour synchroniser ce téléphone.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Se connecter" })).toHaveAttribute("href", "/fr/login");
});

// poultry-pwa §0.6: a new worker waits for the user's tap, then takes over and the page reloads. In every open tab: once
// one tab's tap activated it, the old precached chunks are gone, and another tab's tap reloads that tab too.
test("a new version waits for the user, then reloads the page, in each open tab", async ({ page }) => {
  await page.goto("/fr/login");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.getByText("Une nouvelle version de l’application est prête.")).toBeHidden();
  const other = await page.context().newPage();
  await other.goto("/fr/install");
  await expect.poll(() => other.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

  // The next deploy, as the browser sees it: a changed worker script for the same scope. (Playwright can't rewrite the
  // browser's own update check of /serwist/sw.js, so the "new" script is the same one at another URL.)
  await page.evaluate(() => navigator.serviceWorker.register("/serwist/sw.js?next", { scope: "/", type: "module" }));
  await expect(page.getByText("Une nouvelle version de l’application est prête.")).toBeVisible({ timeout: 20_000 });
  await expect(other.getByText("Une nouvelle version de l’application est prête.")).toBeVisible();

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Mettre à jour" }).click();
  await reloaded;
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toMatch(/\/serwist\/sw\.js\?next$/);

  const otherReloaded = other.waitForEvent("load");
  await other.getByRole("button", { name: "Mettre à jour" }).click();
  await otherReloaded;
  expect(await other.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toMatch(/\/serwist\/sw\.js\?next$/);
});

// Vercel's Skew Protection adds ?dpl=<deployment id> to /_next/static URLs; the precache keys have none.
test("offline, a precached script asked with Skew Protection's ?dpl= comes from the precache", async ({ page, context }) => {
  await page.goto("/fr/login");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const src = await page.locator('script[src*="/_next/static/"]:not([nomodule])').first().getAttribute("src");

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  const served = await page.evaluate(async (path) => {
    const url = new URL(path!, location.href);
    url.searchParams.set("dpl", "dpl_next");
    const res = await fetch(url);
    return { status: res.status, length: (await res.text()).length };
  }, src);
  expect(served.status).toBe(200);
  expect(served.length).toBeGreaterThan(0);
});

// The phone's « Plus » tab is a precached shell too: offline, the screens it lists (farms, eggs, climate…) stay reachable.
test("offline, « Plus » opens and leads to a precached screen", async ({ page, context }) => {
  test.setTimeout(90_000);
  await ownerWithFarm(page, "Élevage du Menu");
  await scopeRemembered(page);
  await controlled(page); // shells precached

  await context.setOffline(true);
  await context.route("**", (route) => route.abort("internetdisconnected"));
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Plus", exact: true }).click();
  await expect(page).toHaveURL(/\/fr\/more$/);
  await expect(page.getByRole("heading", { level: 1, name: "Plus" })).toBeVisible();
  // A full load too (a phone that restarted): the shell comes from the precache, not the offline page.
  expect((await page.reload())?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole("region", { name: "Argent" })).toBeVisible(); // the owner's groups, from the phone's role
  await page.getByRole("main").getByRole("link", { name: "Fermes et bâtiments" }).click();
  await expect(page).toHaveURL(/\/fr\/farms$/);
  await expect(page.getByText("Aucune ferme pour l’instant.").filter({ visible: true })).toBeVisible();
});
