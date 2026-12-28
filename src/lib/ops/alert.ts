type Alerts = {
  sms_cap_50: Record<string, number>;
  sms_cap_100: Record<string, number>;
  scheduler_failed: { step: string }; // a STEPS name in /api/push/dispatch, a fixed string
  [globalCap: `${string}_cap`]: Record<string, number>; // a rate-limit policy's global cap reached (signIn_cap…)
};

/**
 * Alerts for whoever runs the platform: one error-level JSON line per event, which a log alert can match on
 * `"alert":"<event>"`, and, when OPS_ALERT_WEBHOOK_URL is set, the same event POSTed there as JSON (any incoming
 * webhook: chat, or an email relay); when OPS_ALERT_SMTP_URL, OPS_ALERT_EMAIL_TO and OPS_ALERT_EMAIL_FROM are set,
 * the same event by email too (T136). Webhook and email are independent: one failing doesn't stop the other. Data
 * holds numbers and fixed names only, so no phone number or IP can slip in (law 09-08). Never throws, and never holds
 * the request: inside one, both sends run after the response (`after`).
 * `next/server` and `nodemailer` are imported only when there is something to send: scripts bundled for plain Node
 * (db:seed:demo, org:*) reach this file through the rate limiter, and Node's ESM loader can't resolve `next/server`.
 */
export function alertOps<E extends keyof Alerts>(event: E, data: Alerts[E]) {
  const line = { level: "error", alert: event, ...data };
  console.error(JSON.stringify(line));
  const url = process.env.OPS_ALERT_WEBHOOK_URL;
  const { OPS_ALERT_SMTP_URL: smtp, OPS_ALERT_EMAIL_TO: to, OPS_ALERT_EMAIL_FROM: from } = process.env;
  const mail = !!(smtp && to && from); // src/lib/env.ts refuses a half-set group in production
  if (!url && !mail) return;
  // `text` and `content` are the message fields Slack-style and Discord webhooks display.
  const text = `${event} ${Object.entries(data).map(([k, v]) => `${k}=${v}`).join(" ")}`;
  const body = JSON.stringify({ ...line, text, content: text });
  const post = (url: string) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(3_000),
    }).then(
      (res) => void (!res.ok && console.error(JSON.stringify({ level: "error", alertWebhook: res.status }))),
      (e: unknown) => console.error(JSON.stringify({ level: "error", alertWebhook: e instanceof Error ? e.name : typeof e })), // never the URL: it is a secret
    );
  // SMTP has no overall timeout: each step (DNS, connect, greeting, every reply) is bounded to 3 s instead.
  const email = () =>
    import("nodemailer")
      .then(({ createTransport }) =>
        createTransport({ url: smtp, dnsTimeout: 3_000, connectionTimeout: 3_000, greetingTimeout: 3_000, socketTimeout: 3_000 }).sendMail({
          from,
          to,
          subject: `Ops alert: ${event}`,
          text: `${text}\n\n${body}`,
        }),
      )
      .then(
        () => {},
        // The error's code (EAUTH, ETIMEDOUT…) or name only: its message can hold the host, the user or an address.
        (e: unknown) =>
          console.error(JSON.stringify({ level: "error", alertEmail: e instanceof Error ? ((e as { code?: unknown }).code ?? e.name) : typeof e })),
      );
  const send = () => Promise.all([url && post(url), mail && email()]);
  // Outside a request (a script, a test), or where next/server doesn't load, `after` throws: fire and forget instead.
  void import("next/server").then(({ after }) => after(send)).catch(() => void send());
}
