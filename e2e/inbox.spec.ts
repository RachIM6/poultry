import { expect, test } from "@playwright/test";
import { outboxEmpty, ownerWithFarm, query, scopeRemembered } from "./auth";

// T12 acceptance, browser part: a test notification reaches the inbox. The push itself needs a real phone
// (headless Chromium has no push service): checked by hand on Android and an installed iPhone.
test("a test notification reaches the inbox and can be marked read", async ({ page }) => {
  test.setTimeout(60_000);
  const e164 = await ownerWithFarm(page, "Ferme des Notifications");
  await scopeRemembered(page);
  await page.goto("/fr/inbox");
  await expect(page.getByText("Aucune notification.")).toBeVisible();

  const tabs = page.getByRole("navigation", { name: "Notifications" });
  await tabs.getByRole("link", { name: "Réglages" }).click(); // the push settings and the test are a tab of their own
  await expect(page).toHaveURL(/\/fr\/inbox\?tab=settings$/);
  // T145 (SPEC N2): the user's own quiet hours, 22:00 to 06:00 by default, changed and kept on the server.
  const quiet = page.locator("section").filter({ has: page.getByRole("heading", { name: "Heures calmes" }) });
  await expect(quiet.getByLabel("De", { exact: true })).toHaveValue("22:00");
  await expect(quiet.getByLabel("À", { exact: true })).toHaveValue("06:00");
  await quiet.getByLabel("De", { exact: true }).fill("21:30");
  await quiet.getByLabel("À", { exact: true }).fill("05:45");
  await quiet.getByRole("button", { name: "Enregistrer" }).click();
  await expect(quiet.getByRole("status")).toHaveText("Enregistré.");
  const hours = async () =>
    await query<{ quietStart: string; quietEnd: string }>(`SELECT p."quietStart", p."quietEnd" FROM "NotificationPreference" p JOIN "User" u ON u.id = p."userId" WHERE u."phoneNumber" = $1`, [e164]);
  await expect.poll(hours).toEqual([{ quietStart: "21:30", quietEnd: "05:45" }]);
  await page.getByRole("button", { name: "M’envoyer une notification de test" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Envoyée" })).toBeVisible();
  await tabs.getByRole("link", { name: /^Non lues/ }).click();
  const item = page.getByRole("button", { name: /Notification de test/ });
  await expect(item).toBeVisible(); // pulled into the phone's inbox
  await expect(item).toContainText("Non lue");

  await item.click();
  await expect(item).not.toContainText("Non lue"); // read, it stays in « Non lues » until the tab is left
  await expect(tabs.getByRole("link", { name: /^Non lues/ })).toContainText("0");
  await outboxEmpty(page);
  const readAt = async () =>
    (
      await query<{ readAt: Date | null }>(
        `SELECT n."readAt" FROM "Notification" n JOIN "User" u ON u.id = n."userId" WHERE u."phoneNumber" = $1`,
        [e164],
      )
    )[0]?.readAt ?? null;
  await expect.poll(readAt).not.toBeNull(); // the read receipt synced
});
