import { readJson, tooLarge } from "@/lib/security/body";
import { isSameOriginRequest } from "@/lib/security/csrf";
import { changePassword } from "@/modules/identity";
import { forgetPushSubscriptions } from "@/modules/notifications";

// « Informations personnelles »: a new password, with the current one. Every session of the user ends and every
// device's pushes stop; this device gets a new session (Set-Cookie, as sign-in). A route handler, not a server action:
// a cookie set in an action re-renders the page with the request's old cookie, whose session is gone.
export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) return Response.json({ ok: false, messageKey: "errors.FORBIDDEN" }, { status: 403 });
  const read = await readJson(req);
  if (!read.ok) return tooLarge();
  const body = read.value as { currentPassword?: unknown; newPassword?: unknown; confirmPassword?: unknown } | null;
  const result = await changePassword(req.headers, { current: body?.currentPassword, next: body?.newPassword, confirm: body?.confirmPassword }, forgetPushSubscriptions);

  if (result.ok) return Response.json({ ok: true }, { headers: result.value }); // carries the Set-Cookie
  const status = { UNAUTHENTICATED: 401, TOO_MANY_REQUESTS: 429 }[result.error as string] ?? 400;
  return Response.json(
    { ok: false, messageKey: `errors.${result.error}` },
    { status, headers: status === 429 ? { "Retry-After": "3600" } : undefined },
  );
}
