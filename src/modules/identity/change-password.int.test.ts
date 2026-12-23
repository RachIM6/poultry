import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as changeRoute } from "@/app/api/auth/change-password/route";
import { POST as signInRoute } from "@/app/api/auth/sign-in/route";
import { POST as signUpRoute } from "@/app/api/auth/sign-up/route";
import { db } from "@/lib/db";
import { changePassword, getSession, hasPassword, issueResetFor, resetPassword, type ForgetDevices } from "@/modules/identity";

// « Informations personnelles »: a signed-in user changes their own password. Real sign-up and sign-in requests make
// the sessions; the captcha is disabled (vitest.config.ts).

const ORIGIN = "http://localhost:3000";
const PASSWORD = "bab el had 2026";
const NEW = "a brand new phrase";

beforeEach(() => vi.stubEnv("APP_ORIGIN", ORIGIN));
afterEach(() => vi.unstubAllEnvs());

const post = (route: (req: Request) => Promise<Response>, path: string, body: unknown) =>
  route(
    new Request(`${ORIGIN}/api/auth/${path}`, {
      method: "POST",
      headers: { origin: ORIGIN, "x-requested-with": "poultry", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const cookieOf = (res: Response, ip?: string) =>
  new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), ...(ip ? { "x-forwarded-for": ip } : {}) });
const signUp = async (phone: string) => cookieOf(await post(signUpRoute, "sign-up", { firstName: "Karim", lastName: "Ben Ahmed", phone, password: PASSWORD, locale: "fr" }));
const signIn = async (identifier: string, password = PASSWORD) => post(signInRoute, "sign-in", { identifier, password, locale: "fr" });
// What the app passes (notifications forgetPushSubscriptions; identity can't import it, CAPABILITY-MAP). e2e/login.spec.ts covers the real one.
const forgetPushes: ForgetDevices = (tx, userId) => tx.pushSubscription.deleteMany({ where: { userId } });
const change = (headers: Headers, current: string, next = NEW, confirm = next) => changePassword(headers, { current, next, confirm }, forgetPushes);
/** A successful change's Set-Cookie, as the browser sends it back: this device's new session. */
const changed = (result: Awaited<ReturnType<typeof change>>) => {
  if (!result.ok) throw new Error(result.error);
  return new Headers({ cookie: result.value.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
};
const attributes = (setCookies: string[]) => setCookies.map((c) => c.split(";").slice(1).map((a) => a.trim()).filter((a) => !/^expires=/i.test(a)).sort());
const events = (action: string) => db.authEvent.findMany({ where: { action }, orderBy: { id: "asc" } });
const hashOf = async (phone: string) =>
  (await db.account.findFirstOrThrow({ where: { providerId: "credential", user: { phoneNumber: phone } } })).password;

describe("changePassword", () => {
  beforeEach(() => db.rateLimitHit.deleteMany());

  it("ends every session, this one's token too, opens a new one here, forgets the pushes, and only the new password signs in; audited", async () => {
    const here = await signUp("0647000001");
    const signedIn = await signIn("0647000001");
    const others = [cookieOf(signedIn), cookieOf(await signIn("0647000001"))];
    const someoneElse = await signUp("0647000002");
    const [me, them] = [(await getSession(here))!.userId, (await getSession(someoneElse))!.userId];
    const before = (await getSession(here))!.sessionId;
    const pushes = (userId: string) => db.pushSubscription.count({ where: { userId } });
    for (const [userId, n] of [[me, 1], [me, 2], [them, 3]] as const)
      await db.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/change-${n}`, p256dh: "k", auth: "a" } });
    const org = await db.organization.create({ data: { name: "Élevage du Mot de Passe" } });
    await db.membership.create({ data: { organizationId: org.id, userId: me, role: "owner" } });
    if (!(await issueResetFor("0647000001")).ok) throw new Error("no reset code");

    const result = await change(here, PASSWORD);
    expect(result.ok && attributes(result.value.getSetCookie())).toEqual(attributes(signedIn.headers.getSetCookie())); // sign-in's cookie
    const fresh = changed(result);
    expect(fresh.get("cookie")).toMatch(/^__Secure-sid=/);
    expect(await getSession(here)).toBeNull(); // a leaked cookie dies with the old password
    expect(await getSession(fresh)).toMatchObject({ userId: me, phone: "+212647000001" });
    expect((await getSession(fresh))!.sessionId).not.toBe(before);
    expect(await db.session.count({ where: { userId: me } })).toBe(1); // only this device's new one
    expect(await db.passwordReset.count({ where: { userId: me } })).toBe(0);
    for (const other of others) expect(await getSession(other)).toBeNull();
    expect(await getSession(someoneElse)).not.toBeNull(); // nobody else's sessions
    expect(await pushes(me)).toBe(0); // a lost or shared phone stops showing this user's notifications (the page re-registers this one)
    expect(await pushes(them)).toBe(1); // someone else's stay
    expect((await signIn("0647000001")).status).toBe(401); // the old password
    expect((await signIn("0647000001", NEW)).status).toBe(200);

    expect((await events("password_changed")).at(-1)).toMatchObject({ reason: "other_sessions_ended:2;session_rotated", phone: "+2126•••••01" });
    expect(await db.auditEvent.findMany({ where: { organizationId: org.id, entity: "Session", action: "revoke" } })).toMatchObject([
      { userId: me, after: { passwordChanged: true, otherDevices: 2 } },
    ]);
    const stored = JSON.stringify(await db.authEvent.findMany());
    for (const secret of [PASSWORD, NEW, "647000001"]) expect(stored).not.toContain(secret);
  });

  it("a reset code issued before the change no longer works after it", async () => {
    const here = await signUp("0647000060");
    const issued = await issueResetFor("0647000060");
    if (!issued.ok) throw new Error(issued.error);
    changed(await change(here, PASSWORD));
    expect(await resetPassword("0647000060", issued.value.code, "yet another phrase", "fr", {}, forgetPushes)).toEqual({ ok: false, error: "INVALID_RESET_CODE" });
    expect((await signIn("0647000060", NEW)).status).toBe(200);
  });

  it("a wrong current password is one uniform error, audited, and changes nothing", async () => {
    const here = await signUp("0647000010");
    const before = await hashOf("+212647000010");
    const me = (await getSession(here))!.userId;
    await db.pushSubscription.create({ data: { userId: me, endpoint: "https://fcm.googleapis.com/fcm/send/change-kept", p256dh: "k", auth: "a" } });
    for (const current of ["not the password", "", "x".repeat(200)])
      expect(await change(here, current)).toEqual({ ok: false, error: "INVALID_CURRENT_PASSWORD" });
    expect(await hashOf("+212647000010")).toBe(before);
    expect(await db.pushSubscription.count({ where: { userId: me } })).toBe(1); // a refusal forgets no device
    expect((await events("password_change_failed")).map((e) => e.reason)).toEqual(["wrong_password", "wrong_password", "wrong_password"]);
    expect((await signIn("0647000010")).status).toBe(200);
  });

  it("the new password follows sign-up's rules and must match its confirmation, checked before any try is spent", async () => {
    const here = await signUp("0647000020");
    expect(await change(here, PASSWORD, "short")).toEqual({ ok: false, error: "PASSWORD_TOO_SHORT" });
    expect(await change(here, PASSWORD, "y".repeat(129))).toEqual({ ok: false, error: "PASSWORD_TOO_LONG" });
    expect(await change(here, PASSWORD, "azertyuiop")).toEqual({ ok: false, error: "WEAK_PASSWORD" });
    expect(await change(here, PASSWORD, "mon numéro 0647000020")).toEqual({ ok: false, error: "WEAK_PASSWORD" }); // their own phone
    expect(await change(here, PASSWORD, NEW, "a brand new phrasE")).toEqual({ ok: false, error: "PASSWORDS_DIFFER" });
    expect(await db.rateLimitHit.count({ where: { key: { startsWith: "changePassword:" } } })).toBe(0);
    expect((await signIn("0647000020")).status).toBe(200);
  });

  it("refuses without a session, and an account with no password has nothing to change", async () => {
    expect(await change(new Headers(), PASSWORD)).toEqual({ ok: false, error: "UNAUTHENTICATED" });
    const here = await signUp("0647000030");
    const me = (await getSession(here))!.userId;
    expect(await hasPassword(me)).toBe(true);
    await db.account.updateMany({ where: { userId: me }, data: { password: null } }); // as an SMS-code account
    expect(await hasPassword(me)).toBe(false);
    expect(await change(here, PASSWORD)).toEqual({ ok: false, error: "INVALID_CURRENT_PASSWORD" });
    expect((await events("password_change_failed")).at(-1)).toMatchObject({ userId: me, reason: "no_password" });
  });

  it("5 tries an hour per user, then refused even with the right password; sign-in still works, and a success resets", async () => {
    const here = await signUp("0647000040");
    for (let i = 0; i < 4; i++) await change(here, "not the password");
    const fresh = changed(await change(here, PASSWORD)); // the 5th try
    expect(await db.rateLimitHit.count({ where: { key: { startsWith: "changePassword:" } } })).toBe(0); // reset

    for (let i = 0; i < 5; i++) await change(fresh, "not the password");
    expect(await change(fresh, NEW, "another long phrase")).toEqual({ ok: false, error: "TOO_MANY_REQUESTS" });
    expect((await events("rate_limited")).at(-1)).toMatchObject({ reason: "changePassword:user", phone: "+2126•••••40" });
    expect((await signIn("0647000040", NEW)).status).toBe(200); // the account never locks
  });

  it("per IP once a proxy is trusted (20 / h), across users", async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    const here = cookieOf(await post(signUpRoute, "sign-up", { firstName: "Karim", lastName: "Ben Ahmed", phone: "0647000050", password: PASSWORD, locale: "fr" }), "105.66.9.9");
    await db.rateLimitHit.createMany({ data: Array.from({ length: 20 }, () => ({ key: "changePassword:ip:3600:105.66.9.9" })) });
    expect(await change(here, PASSWORD)).toEqual({ ok: false, error: "TOO_MANY_REQUESTS" });
    expect((await events("rate_limited")).at(-1)).toMatchObject({ reason: "changePassword:ip", ip: "105.66.9.0/24" });
    here.set("x-forwarded-for", "105.66.8.8");
    changed(await change(here, PASSWORD));
    // A success forgets the user's tries only: one IP can't clear its cap across users by changing its own password.
    expect(await db.rateLimitHit.count({ where: { key: "changePassword:ip:3600:105.66.8.8" } })).toBe(1);
    expect(await db.rateLimitHit.count({ where: { key: { startsWith: "changePassword:user:" } } })).toBe(0);
  });

  it("POST /api/auth/change-password: same-origin only; a success answers with the new session's cookie", async () => {
    const here = await signUp("0647000070");
    const send = (extra: Record<string, string>) =>
      changeRoute(
        new Request(`${ORIGIN}/api/auth/change-password`, {
          method: "POST",
          headers: { cookie: here.get("cookie")!, "content-type": "application/json", ...extra },
          body: JSON.stringify({ currentPassword: PASSWORD, newPassword: NEW, confirmPassword: NEW }),
        }),
      );
    expect((await send({})).status).toBe(403); // no Origin, no custom header: never reaches the password
    const res = await send({ origin: ORIGIN, "x-requested-with": "poultry" });
    expect(res.status).toBe(200);
    expect(await getSession(here)).toBeNull();
    expect(await getSession(cookieOf(res))).toMatchObject({ phone: "+212647000070" });
  });
});
