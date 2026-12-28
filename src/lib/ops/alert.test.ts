import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { alertOps } from "./alert";

const { createTransport, sendMail } = vi.hoisted(() => {
  const sendMail = vi.fn();
  return { sendMail, createTransport: vi.fn(() => ({ sendMail })) };
});
vi.mock("nodemailer", () => ({ createTransport }));

const log = vi.spyOn(console, "error").mockImplementation(() => {});
// alertOps loads next/server on first use; a server has it loaded already. Loading it here keeps the waits below short.
beforeAll(() => import("next/server"), 30_000);
beforeEach(() => {
  log.mockClear();
  createTransport.mockClear();
  sendMail.mockReset();
  // A local .env (vitest.config.ts loads it) must not turn a channel on here.
  for (const name of ["OPS_ALERT_WEBHOOK_URL", "OPS_ALERT_SMTP_URL", "OPS_ALERT_EMAIL_TO", "OPS_ALERT_EMAIL_FROM"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const SMTP = "smtps://alerts%40ferme.example:secret-pass@smtp.secret-host.example:465";
const stubEmail = () => {
  vi.stubEnv("OPS_ALERT_SMTP_URL", SMTP);
  vi.stubEnv("OPS_ALERT_EMAIL_TO", "ops@ferme.example");
  vi.stubEnv("OPS_ALERT_EMAIL_FROM", "alerts@ferme.example");
};

it("logs one line and sends nothing without a webhook or the whole email group", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  alertOps("sms_cap_50", { count: 150, cap: 300 });
  vi.stubEnv("OPS_ALERT_SMTP_URL", SMTP); // to and from missing: email stays off (production refuses to start)
  alertOps("sms_cap_50", { count: 150, cap: 300 });

  const line = JSON.stringify({ level: "error", alert: "sms_cap_50", count: 150, cap: 300 });
  expect(log.mock.calls).toEqual([[line], [line]]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(fetch).not.toHaveBeenCalled();
  expect(createTransport).not.toHaveBeenCalled();
});

it("posts the event as JSON to the webhook, with a 3 s timeout", async () => {
  vi.stubEnv("OPS_ALERT_WEBHOOK_URL", "https://hooks.example.test/T0/abc");
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  alertOps("scheduler_failed", { step: "postings" });

  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://hooks.example.test/T0/abc");
  expect(init.method).toBe("POST");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(init.body as string)).toEqual({
    level: "error",
    alert: "scheduler_failed",
    step: "postings",
    text: "scheduler_failed step=postings",
    content: "scheduler_failed step=postings",
  });
  expect(createTransport).not.toHaveBeenCalled();
});

it("never throws when the webhook fails, and logs no URL", async () => {
  vi.stubEnv("OPS_ALERT_WEBHOOK_URL", "https://hooks.example.test/T0/secret");
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed https://hooks.example.test/T0/secret"))));
  expect(() => alertOps("sms_cap_100", { count: 300 })).not.toThrow();
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
  expect(log.mock.calls[1]).toEqual([JSON.stringify({ level: "error", alertWebhook: "TypeError" })]);

  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  alertOps("sms_cap_100", { count: 300 });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(4));
  expect(log.mock.calls[3]).toEqual([JSON.stringify({ level: "error", alertWebhook: 404 })]);
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
});

it("emails the event when the three settings are set: subject names it, body is the webhook's text and JSON", async () => {
  stubEmail();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  sendMail.mockResolvedValue({});
  alertOps("sms_cap_50", { count: 150, cap: 300 });

  await vi.waitFor(() => expect(sendMail).toHaveBeenCalledOnce());
  expect(createTransport).toHaveBeenCalledWith({ url: SMTP, dnsTimeout: 3_000, connectionTimeout: 3_000, greetingTimeout: 3_000, socketTimeout: 3_000 });
  const json = { level: "error", alert: "sms_cap_50", count: 150, cap: 300, text: "sms_cap_50 count=150 cap=300", content: "sms_cap_50 count=150 cap=300" };
  expect(sendMail).toHaveBeenCalledWith({
    from: "alerts@ferme.example",
    to: "ops@ferme.example",
    subject: "Ops alert: sms_cap_50",
    text: `sms_cap_50 count=150 cap=300\n\n${JSON.stringify(json)}`,
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledOnce(); // the alert line only: no failure
});

it("never throws when the email fails, and logs its code or name without the URL, host, user or address", async () => {
  stubEmail();
  const failure = Object.assign(new Error(`Invalid login for alerts@ferme.example at smtp.secret-host.example (${SMTP})`), { code: "EAUTH" });
  sendMail.mockRejectedValue(failure);
  expect(() => alertOps("sms_cap_100", { count: 300 })).not.toThrow();
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
  expect(log.mock.calls[1]).toEqual([JSON.stringify({ level: "error", alertEmail: "EAUTH" })]);

  createTransport.mockImplementationOnce(() => {
    throw new TypeError(`bad url ${SMTP}`);
  });
  alertOps("sms_cap_100", { count: 300 });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(4));
  expect(log.mock.calls[3]).toEqual([JSON.stringify({ level: "error", alertEmail: "TypeError" })]);
  const logged = JSON.stringify(log.mock.calls);
  for (const secret of ["secret", "ferme.example"]) expect(logged).not.toContain(secret);
});

it("keeps webhook and email independent: either one failing doesn't stop the other", async () => {
  vi.stubEnv("OPS_ALERT_WEBHOOK_URL", "https://hooks.example.test/T0/abc");
  stubEmail();
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  sendMail.mockRejectedValue(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
  alertOps("scheduler_failed", { step: "postings" });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
  expect(fetch).toHaveBeenCalledOnce();
  expect(log.mock.calls[1]).toEqual([JSON.stringify({ level: "error", alertEmail: "ETIMEDOUT" })]);

  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
  sendMail.mockReset().mockResolvedValue({});
  alertOps("scheduler_failed", { step: "postings" });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(4));
  expect(sendMail).toHaveBeenCalledOnce();
  expect(log.mock.calls[3]).toEqual([JSON.stringify({ level: "error", alertWebhook: "TypeError" })]);
});
