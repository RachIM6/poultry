# M1 task list: "Broiler core"

_Source: [plan.md](plan.md) · [SPEC.md](../SPEC.md). Requirement ids (I1, F2, B4…) refer to SPEC §8._

**Definition of done for every task:**
- `pnpm lint && pnpm typecheck && pnpm test` are green.
- New strings exist in `ar.json` and `fr.json`.
- New farm-data tables have `organizationId` and isolation tests.
- Edits and deletes write an audit event.

Abbreviations: **AC** = acceptance criteria, **e2e** = end-to-end test.

**File paths:**
- For **strict** modules (`flock`, `health`, `inventory`, `sales`), file names below map to `domain/` (pure rules such as `kpi.ts`, `withdrawal.ts`), `application/` (use cases) and `infrastructure/` (Prisma). See ADR-008 and the `poultry-ddd` skill.
- Auth tasks follow `poultry-auth`.

---

## Pilot readiness (2026-11-25)

Where the pilot stands after the merges of 2026-11-24 and 25. The features of M1 to M6 are built (index in [plan.md](plan.md)). What is left needs the owner, a vendor, an expert, a person or a real device. Open PRs: #269 (the release to `main`) and #284 (a laying flock's schedule on any books).

**Done without the host (all merged into `develop`):**
- **Login and abuse protection:**
  - self-hosted captcha, auth audit table, security headers and the T25 fixes (T26 below, [t25 report](../docs/t25-security-and-performance.md));
  - **password login** (#271, [ADR-015](../docs/decisions/ADR-015-password-login.md)): sign-in with the phone or the email and a password; owners sign up on their own; members and partners join with a one-time invite code shown once to the owner; the owner (or the operator's `pnpm user:reset`) gives a one-time reset code. SMS code login stays in the code, off (`AUTH_SMS_ENABLED`). **T26 no longer waits on OQ2 for login**;
  - a reset also forgets the user's push devices (#276); the phone remembers who is signed in before the first signed-in page (#282).
- **Operation:**
  - production start check, `GET /api/health`, privacy-safe error log line (#256);
  - scheduler that runs every step even when one fails, and the `sms_cap_50` / `sms_cap_100` alert lines (#257);
  - `alertOps()` also posts to `OPS_ALERT_WEBHOOK_URL` when it is set; retention periods with a daily purge; no personal data in Prisma errors (#263);
  - encrypted daily backup, restore script and a round-trip drill in CI (#254, [backup.md](../docs/backup.md));
  - production Docker image, release step and runbook (#258, [deploy.md](../docs/deploy.md)).
- **Law 09-08 tools and drafts:**
  - export and deletion of an organisation's data, books kept 10 years (#255, [data-requests.md](../docs/data-requests.md)); a left organisation is read-only for its 30 days, and one member's export and deletion (#262);
  - CNDP drafts in French ([docs/cndp/](../docs/cndp/README.md)) and [ADR-016](../docs/decisions/ADR-016-hosting-and-transfers.md) (#265).
- **Compliance content:** the notifiable diseases card, the ONSSA checklist lines from arrêté 2127-05, the Marek and H9N2 vaccine types (#266).
- **Quality guards and fixes:** the a11y guard covers roles, hidden controls, 320 px, contrast and file inputs (#273); UI follow-ups (#270); what a dress rehearsal of the demo found (#279, #282, #283).
- **Finance corrections from the PCA text** (decided defaults, to review): accrued interest, subsidies on land and long-term asset debts (#268); a batch in progress and pullets at production cost (#274, #278); a suggested cost per egg (#280); budget supplier delays (#277); default cash box and bank account (#281); a laying flock's batch result (#283). The owner can reopen a closed batch (#275).
- CI on every push to `develop` and `main` (#117), the JS size check, the quick guides ([FR](../docs/quick-guide-fr.md), [AR](../docs/quick-guide-ar.md)).

**The demo path (client demo, synthetic data only):**
- **Host:** Vercel (Paris, `cdg1`) and Supabase (Paris, `eu-west-3`) (#264, #267): step by step in [deploy-vercel-supabase.md](../docs/deploy-vercel-supabase.md). The Docker path of #258 stays for a later real host.
- **Rule:** [ADR-016](../docs/decisions/ADR-016-hosting-and-transfers.md): synthetic data only (the US is not on the CNDP's adequate list). Before any real data: host in Morocco, or an F-118 filing per recipient and the art. 23 contracts.
- **Data:** `pnpm db:seed:demo` (#272): 406 writes through the sync push, in two organisations (Ferme Démo Ben Ahmed and SARL Démo Avicole), idempotent.
- **Script:** [demo-script-fr.md](../docs/demo-script-fr.md), 15 minutes, rehearsed on a production build (#279).
- **Switches:** `DEMO_MODE=1` (the « données fictives » banner, read at build time) and password login. The demo seed prints the vet's and the accountant's invite codes.
- **Not seeded on purpose:** vaccinations (the protocol templates are empty), strain curves (OQ5).

**Waits on the owner:**
- **Vercel and Supabase:** the Supabase project and its CA file, and the Vercel environment variables (`DATABASE_URL`, `DATABASE_CA_CERT`, `APP_ORIGIN`, `BETTER_AUTH_SECRET`, `CAPTCHA_HMAC_KEY`, `CRON_SECRET`, `CLIENT_IP_HEADER`, optional VAPID keys, `DEMO_MODE=1`). Seeding the demo needs the same `BETTER_AUTH_SECRET` and a `DEMO_PASSWORD`.
- **Release PR #269** (`develop` to `main`), and a decision on #284.
- **A real host (OQ1), for real data:** the deploy `.env` values, `TRUSTED_PROXY_HOPS` (the Vercel path uses `CLIENT_IP_HEADER`), the backup cron line, one timed real restore, brotli. Hosting in Morocco, or F-118 filings (ADR-016).
- **CNDP filing:** the declarations in [docs/cndp/](../docs/cndp/README.md) are drafts « à faire relire par un juriste / la CNDP »; filing is the owner's ([ADR-007](../docs/decisions/ADR-007-data-protection-and-hosting.md)).
- **SMS vendor (OQ2):** no longer blocks login (ADR-015). Needed only to turn SMS code login back on, and for self-service reset by SMS.
- **Alert channel:** the value of `OPS_ALERT_WEBHOOK_URL` (Slack, Discord or any JSON webhook), or the three email settings `OPS_ALERT_SMTP_URL`, `OPS_ALERT_EMAIL_TO`, `OPS_ALERT_EMAIL_FROM` (T136), or the host's log alerting on `"alert":"sms_cap_50"`, `"sms_cap_100"` and `"scheduler_failed"`.
- **Off-site backup storage** and who keeps the passphrase. Deleted rows stay in backups until those rotate: say so in the CNDP file.
- **A lawyer's review** of [data-requests.md](../docs/data-requests.md) (the 10-year reading of law 9-88, the retention table) and of the CNDP drafts.
- **Vet review:** Checkpoint F (OQ4), the register and disposal methods of M2-compliance, the notifiable diseases card and the ONSSA checklist lines, the Arabic medical terms.
- **Expert-comptable review** of the charts, posting rules and an exported month (M2-finance, M6), and of the PCA readings of 2026-11-24 and 25.
- **A native Arabic review** of the interface and of [the Arabic guide](../docs/quick-guide-ar.md).
- **Real-device checks:** Checkpoints A, C and D (install, offline sync, push on Android and iPhone), the 60 s daily entry with 3 testers (T16), the performance measurement on a mid-range Android (T25), the captcha timing on a low-end phone.
- **Breed curves licence (OQ5):** until then no curve values are committed (T11).

**Where the decided defaults live** (the expert reviews start here; each is "decided default, to review"):

| Subject | Where |
|---|---|
| Finance: FQ1 to FQ30, the readings settled from the PCA text (FQ16 to FQ19, FQ23), FN13 to FN15 and FC6 rules, the default cash box and bank account | [SPEC-finance.md](../SPEC-finance.md) §9 ("Decided defaults, to review", "Settled from the PCA text", "FN14 allocation keys", "Official statements") |
| Compliance: register, disposal, downtime, notifiable diseases, ONSSA checklist (CQ1 to CQ9) | [SPEC-m2-compliance.md](../SPEC-m2-compliance.md) §9 |
| Login: password, invite and reset codes, SMS off | [ADR-015](../docs/decisions/ADR-015-password-login.md) |
| Hosting, transfers abroad, synthetic data only | [ADR-016](../docs/decisions/ADR-016-hosting-and-transfers.md) |
| Retention, export, deletion, the 30 days after leaving | [docs/data-requests.md](../docs/data-requests.md) |
| Backups: gpg AES256, 7 daily + 4 weekly, RPO 24 h | [docs/backup.md](../docs/backup.md) |
| The demo on Vercel and Supabase: 4 MiB uploads, daily cron, RLS, a pool of 3 | [docs/deploy-vercel-supabase.md](../docs/deploy-vercel-supabase.md) |
| Reopening a closed batch (B6), the vaccination programme left per farm (OQ4) | [SPEC.md](../SPEC.md) §8 B6 and §10 |

---

## Phase 1: Foundation

### T1: Scaffold app and tooling
**Description:** Create the Next.js (App Router, TypeScript strict) app with pnpm, Tailwind, ESLint, Vitest, Playwright and a GitHub Actions workflow running lint, typecheck and tests. Add the module folders and the ESLint `no-restricted-imports` boundary rule for the M1 modules.
**AC:**
- [x] `pnpm dev` serves a placeholder page. `pnpm build` succeeds. (Build + `pnpm start` verified by the Playwright smoke test.)
- [x] Importing `src/modules/sales/service.ts` from `src/modules/flock/` fails lint. Importing `src/modules/inventory/index.ts` from `flock` passes. (`eslint.boundaries.test.ts`)
- [x] CI runs lint + typecheck + unit tests on every push. (PR #2 `checks` job green.)

**Verify:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. CI is green on a branch.
**Dependencies:** none
**Files:** `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`
**Size:** M

### T2: Database and integration-test harness
**Description:** Docker Compose Postgres, Prisma init, first models (`Organization`, `User`, `Membership`, `AuditEvent`), seed script stub, and a test helper that runs integration tests against a separate database that is reset per file.
**AC:**
- [x] `docker compose up -d db && pnpm db:migrate && pnpm db:seed` works on a clean machine. (Prisma 7.10.1 + pg adapter, Postgres 18 for `uuidv7()`.)
- [x] One `*.int.test.ts` creates and reads an organisation against the test database. (`src/lib/db.int.test.ts`; also asserts the per-file reset.)
- [x] CI runs the integration tests with a Postgres service. (PR #3: `poultry_test` created from scratch, `db.int.test.ts` passed.)

**Verify:** `pnpm test`. CI is green.
**Dependencies:** T1
**Files:** `docker-compose.yml`, `prisma/schema.prisma`, `prisma/seed.ts`, `src/lib/db.ts`, `src/test/db.ts`
**Size:** M

### T3: i18n Arabic/French with RTL shell
**Description:** next-intl with `/[locale]` routing, `ar` as default, `<html lang dir>`, a language switcher, and formatting helpers (money from centimes, grams → kg, farm day in `Africa/Casablanca`, Western digits). Add a CI check for missing keys.
**AC:**
- [x] `/ar` renders RTL and `/fr` renders LTR. The switcher keeps the current page. (`e2e/smoke.spec.ts`, plus a manual check at 375 px.)
- [x] `formatMoney(123450n)` → `1 234,50 DH` in both locales, with Western digits. `farmDay()` returns the right date around the Ramadan time change. Both are covered by unit tests. (`src/lib/format.test.ts`; `farmDayOf` lives in `src/lib/kernel/farm-day.ts`.)
- [x] CI fails when a key is missing in one locale. (A unit test, `src/i18n/messages.test.ts`, instead of a separate script, so the existing `pnpm test` step enforces it.)

**Verify:** `pnpm test -- src/lib/format`. Manual check of both locales on a mobile viewport.
**Dependencies:** T1
**Files:** `src/i18n/*`, `src/app/[locale]/layout.tsx`, `messages/ar.json`, `messages/fr.json`, `src/lib/format.ts`, `scripts/check-messages.ts`
**Size:** M

### T4: PWA shell
**Description:** Web manifest (AR/FR name, icons), Serwist service worker precaching the app shell, offline fallback page, in-app "install the app" guide (Android and iOS steps), and a `navigator.storage.persist()` request.
**AC:**
- [x] Lighthouse reports the app as installable. After the first visit, the shell loads with the network off. (`e2e/pwa.spec.ts`: offline reload is served by the service worker with every request aborted; Chrome parses the manifest cleanly and it meets the install criteria. Lighthouse 12 no longer has a PWA/installable audit, so real installation is checked on a phone at Checkpoint A.)
- [x] The install guide shows the right steps for Android Chrome and for iOS Safari. (e2e with Android and iPhone user agents; one-tap install button when Chrome offers it.)

**Verify:** `pnpm build && pnpm start`. Lighthouse PWA audit. Playwright test: offline reload shows the shell.
**Dependencies:** T1, T3
**Files:** `src/app/manifest.ts`, `src/sw.ts`, `next.config.ts`, `src/app/[locale]/install/page.tsx`, `public/icons/*`
**Size:** M

### ✅ Checkpoint A
- [ ] The app builds, installs on an Android phone and switches AR ↔ FR. CI is green.
- [ ] Human review before Phase 2.

---

## Phase 2: Identity & tenancy

### T5: Phone OTP login and sessions (I1, I2)
**Description:** Evaluate the auth library (Better Auth phone-OTP vs. a minimal in-house version on the same `Session` table) and record the outcome in ADR-005. Then implement login with a Moroccan number, a hashed 6-digit code, the limits from SPEC I1, 30-day database sessions in secure cookies, logout, and a dev OTP sink that prints to the console.
**AC:**
- [x] Login works end to end in dev. A wrong code 5 times locks the code. The 4th request within 15 min is refused. (`src/modules/identity/login.int.test.ts`, `e2e/login.spec.ts`; both limits mutation-checked.)
- [x] The session cookie is `httpOnly; Secure; SameSite=Lax`. Logout invalidates the session on the server. (Cookie is `__Secure-sid`, see ADR-005.)
- [x] ADR-005 is updated to Accepted, with the library decision. (Better Auth 1.7.14; differences from `poultry-auth` listed there.)

**Verify:** integration tests for every OTP rule. Playwright e2e login on a mobile viewport.
**Dependencies:** T2, T3
**Files:** `src/modules/identity/*`, `src/app/api/auth/*`, `src/app/[locale]/login/page.tsx`, `prisma/schema.prisma`, ADR-005
**Size:** M

### T6: Onboarding, legal entity and tenant context (I3, F1)
**Description:** First login → create the organisation and its legal entity (form → accounting profile), and save the language on the user. Build `getTenantContext()` and `can(ctx, action, resource)`, plus a reusable isolation test pattern.
**AC:**
- [x] A new user completes onboarding in AR or FR and lands on an empty dashboard. (`e2e/onboarding.spec.ts`, both locales; manual check at 375 px.)
- [x] Every repository function requires a `ctx`. A test shows that user A gets 404 on organisation B's legal entity. (`getLegalEntity(ctx, id)` → null; `src/modules/farm-registry/service.int.test.ts` with the reusable `twoTenants()` from `src/test/tenant.ts`. `getTenantContext()` lives in `identity`, since `src/lib` may not import modules; `src/lib/tenant.ts` holds the type.)
- [x] The accounting profile is derived correctly for all 6 legal forms (unit test). (`src/modules/farm-registry/schema.test.ts`; mapping from NEEDS-ANALYSIS §3, ⚠️ accountant to validate before M2.)

**Verify:** `pnpm test -- src/modules/farm-registry src/lib/tenant`. e2e onboarding.
**Dependencies:** T5
**Files:** `src/lib/tenant.ts`, `src/lib/permissions.ts`, `src/modules/farm-registry/*`, `src/app/[locale]/onboarding/*`, `prisma/schema.prisma`
**Size:** M

### T7: Members, roles and field visibility (I4, I5)
**Description:** The owner invites members by phone with a role (owner / manager / worker), lists them, changes their role, and removes them (which revokes their sessions). Add a role → action table and server-side stripping of money fields for workers.
**AC:**
- [x] An invited number logs in and joins the organisation with the right role. (`src/modules/identity/members.int.test.ts`; expired or cancelled invitations onboard as a new owner. No invitation SMS: the owner tells the person.)
- [x] A worker's API responses contain **no** price, cost, amount or credit fields. This is checked by tests on the serializers. (`withoutMoney(ctx, dto, fields)` in `src/lib/permissions.ts`, tested in `permissions.test.ts`. No API returns money yet: every money serializer from T13 on must go through it.)
- [x] Removing a member logs out all their devices at their next online request. (Sessions deleted in the same transaction; a role change does the same instead of a `roleVersion` counter, since the role is re-read on every request. `e2e/members.spec.ts` runs the two-browser check.)

**Verify:** integration tests per role. Manual check with two browsers.
**Dependencies:** T6
**Files:** `src/modules/identity/members.ts`, `src/lib/permissions.ts`, `src/app/[locale]/settings/members/*`
**Size:** M

### ✅ Checkpoint B
- [ ] Isolation and role tests pass. Two organisations cannot see each other's data. A worker cannot see money.
- [ ] Human review.

---

## Phase 3: Offline sync

### T8: Sync server: idempotent push and versioned pull (X1–X3)
**Description:** Implement the server side of ADR-003:
- a `Mutation` log table, unique on the mutation id;
- a per-organisation `version` counter and tombstones;
- `POST /api/sync/push`: validates with module Zod schemas, applies each mutation in a transaction with an audit event, returns a result per mutation;
- `GET /api/sync/pull?since=`.

A test-only entity can be used until T10.
**AC:**
- [x] Pushing the same mutation twice applies it once and returns the same result. (Also when both arrive at once; mutation-checked. `src/lib/sync/server.int.test.ts`, with a test-only `note` entity.)
- [x] Pull returns exactly the rows changed after the cursor, including deletions, and only for the caller's organisation. (Versions live on a per-organisation change log, not on each table: see ADR-003 "Implementation notes". Money is stripped for workers on pull.)
- [x] An invalid or forbidden mutation returns `rejected` with a `messageKey`. Valid mutations in the same batch still apply. (Route-level rules in `src/app/api/sync/sync.int.test.ts`: CSRF, 401, body validation, 500 mutations and 120 pushes / min per user.)

**Verify:** `pnpm test -- src/app/api/sync src/lib/sync` (integration).
**Dependencies:** T6
**Files:** `src/lib/sync/server.ts`, `src/app/api/sync/push/route.ts`, `src/app/api/sync/pull/route.ts`, `prisma/schema.prisma`
**Size:** M

### T9: Sync client: Dexie, outbox, status (X1)
**Description:** Dexie database, generic local write → outbox, sync loop (start, `online` event, after a write, every 60 s, Background Sync on Android), pull merge, a sync status badge (pending count, last sync) and a "needs attention" list for rejected mutations.
**AC:**
- [x] Offline writes survive a reload and appear in the pending count. (`e2e/sync.spec.ts`: the static `/fr/sync` shell reloads offline from the precache; unit tests in `src/offline/sync.test.ts`.)
- [x] Back online, the outbox empties and the pending count goes back to 0. (The `online` event triggers the sync; also on start, after a write, on return to the foreground and every 60 s. Background Sync on Android is wired but not testable in Playwright: check on a real phone at Checkpoint C.)
- [x] A rejected mutation appears in "needs attention" with a translated message. (No screen writes until T10, so the e2e queues a raw mutation of an unknown type.)

Also done in T9: one local database per user and organisation with a scope header the server checks (ADR-003 notes); the service worker no longer caches signed-in pages, RSC payloads or `/api` responses (Serwist's `defaultCache` did, since T4; e2e checks Cache Storage); updates wait for the user (update banner, poultry-pwa §0.6); logout warns about unsent changes.

**Verify:** unit tests for the outbox and merge logic (fake IndexedDB). Playwright offline → reload → online scenario.
**Dependencies:** T4, T8
**Files:** `src/offline/db.ts`, `src/offline/outbox.ts`, `src/offline/sync.ts`, `src/components/sync-status.tsx`, `src/sw.ts`
**Size:** M

### T10: Farms and houses offline (F2, F3, F4)
**Description:** The first real vertical slice through sync: create and edit farms (region, province, commune, GPS, ONSSA authorization + expiry) and houses (area, capacity, type) offline.
**AC:**
- [x] A farm and 2 houses created offline are visible after a reload, then sync. A second device sees them after pull. (`e2e/farms.spec.ts`: offline on `/fr/farms`, reload from the precache, back online, then a second browser logs in to the same account.)
- [x] Concurrent edits of the same farm field converge to the last value received. The overwritten value is in the audit log. (`src/modules/farm-registry/farms.int.test.ts`. Updates carry only the changed fields, so edits of different fields on two phones both survive.)

Notes: the screens are one static, precached page (`/[locale]/farms`, a farm opens as `#<id>`). Region, province and commune are free text for now; a reference list can come with reference data. Farms can't be deleted in M1. App code may now import a module's `schema.ts` as well as its `index.ts`, as ADR-008 already said (lint and the skill had only `index`).

**Verify:** e2e: two browser contexts, one offline. Integration test for the merge.
**Dependencies:** T9
**Files:** `src/modules/farm-registry/{schema,service,index}.ts`, `src/app/[locale]/farms/*`, `prisma/schema.prisma`
**Size:** M

### T141: A refused mutation keeps nothing (X1, FN6)
**Description:** `decide` recorded a handler's `fail` as rejected in the same transaction, which then committed: a row written before the refusal stayed on the server while the phone was told it was refused. Branch `fix/t141-refusal-after-write`.
**AC:**
- [x] A handler that writes then returns `fail` with message values: after the push nothing of it is kept, the result is `rejected` with its code and values, the same mutation id replays the rejection without applying, and the next mutation of the push applies. (`src/lib/sync/server.int.test.ts` "keeps nothing a handler wrote before refusing".)
- [x] A real case: a transfer with no legal entity to post into leaves no transfer, journal entry, audit or change row. (`src/modules/finance/treasury.int.test.ts` "keeps no transfer whose posting is refused".) The expense case below is now refused before any write, so the generic test is the only proof for handlers that refuse late.
- [x] A quick expense whose VAT equals its amount (a charge of 0) is refused `VAT_MORE_THAN_AMOUNT` by `checkedExpense`, on record and on correction (where it used to throw a plain `Error`, stopping the push and leaving the phone's outbox retrying), and by the `/expenses` form (`src/components/expenses.tsx`); SPEC-finance FX4. (`treasury.int.test.ts` "refuses an expense whose VAT is its whole amount".) `reverseStanding` and `correctExpense`'s posting no longer throw a plain `Error` on a refusal: a month locked between `changeable`'s read and `postEntry`'s gives a typed `PERIOD_LOCKED`, rolled back by the push.

Audit of every registered mutation (registry, wrappers included). Paths that wrote, then could return a refusal:
- `finance.recordExpense`: `tx.expense.create` (`finance/application/treasury.ts:180`), then `postNow`'s refusal (`:182`, from `postEntry`). Reachable: VAT equal to the amount on a VAT-registered entity passes `checkedExpense` (it refuses only VAT above the amount), the charge line is then 0 and `checkEntry` refuses it (`ONE_SIDE_PER_LINE`); the expense stayed, unposted, and the phone's retry got `ALREADY_EXISTS`. Also a month locked between `postNow`'s and `postEntry`'s reads (`PERIOD_LOCKED`).
- `finance.recordTransfer`: `tx.treasuryTransfer.create` (`treasury.ts:283`), and the first entry's `saveEntry` and audit when the second posting fails, then `postNow`'s refusal (`:285`). Reachable only through the same month-lock race; `NOT_FOUND` (no legal entity) is a state the app never makes. `recordTransferOnline` was already safe (`atomically`).
- `flock.transferToLaying`: the culled birds' entry, change and audit (`flock/application/transfer.ts:67-69`), then `closeBatch`'s refusal (`:72`). Not reachable: `close()` repeats the day check `checkTransfer` passed, on the same batch, with a clock that only moves forward.
- Every other mutation refuses before its first write, or throws (`correctPlacement`'s and `reopenBatch`'s second module throw `Rejection`). None relies on a write kept behind a refusal.

Decided: one change in `src/lib/sync/server.ts` rather than one per handler. Push turns every rejected outcome into a thrown `Rejection` (now carrying the message values), so the transaction, the claim of the mutation id included, rolls back, and the rejection is recorded in a fresh transaction, as a thrown `Rejection` already was: a replay of the id returns it, a concurrent push of the same id waits on the claim as before. Cost: a refused mutation takes a second transaction. `decide` itself is unchanged, so `src/ops/demo`, which batches many mutations to one transaction and stops at any refusal, is unaffected.
**Size:** S

### ✅ Checkpoint C (high risk)
- [ ] Real Android phone + installed iPhone: offline for a day, edit, reload, go online, converge. No loss, no duplicates.
- [ ] **ADR-003 set to Accepted, or revised.**
- [ ] Human review.

---

## Phase 4: Reference data, notifications, stock

### T11: Reference data (R1–R4)
**Description:**
- Seed broiler strains Ross 308 and Cobb 500 with daily standard weight and cumulative feed, with source and version stored per curve (OQ5).
- Seed the default vaccination protocol template (flagged "to be reviewed by vet").
- Seed the product catalogue: feed phases, vaccines, medicines with meat withdrawal days.
- Make all of it versioned and pullable for offline use.

**AC:**
- [x] Reference data is available offline after the first sync. (`GET /api/reference` with an ETag, kept in the phone's device database and refreshed after each sync; `e2e/protocol.spec.ts` reloads offline.)
- [ ] Day 35 standard weight for each strain matches the source document. This is a manual spot check of 5 values per strain. **Blocked on OQ5:** the import format, seed and lookup (`standardAt`, linear between published days, never extrapolated) are done and tested, but no curve values are committed: they must come from the Aviagen and Cobb documents, never from memory, and their licence is OQ5. See `prisma/seed/reference/curves/README.md`.
- [x] Farms can copy and edit the protocol. The global template stays read-only. (Per organisation, offline, through sync; `src/modules/reference-data/protocols.int.test.ts` and the e2e.)

Decisions (2026-11-04, taken without asking, to keep going): the default protocol template is **empty and flagged "not reviewed by a vet"** (OQ4), and the catalogue holds only the 3 feed phases and 3 generic vaccines, with no withdrawal days. No schedule days or withdrawal periods were invented. The copy is per organisation, not per farm, because `reference-data` may not depend on `farm-registry`. CI now runs `pnpm db:seed` before e2e.

**Verify:** `pnpm db:seed`. Unit test on curve lookup (interpolation between days). Manual spot check.
**Dependencies:** T10
**Files:** `src/modules/reference-data/*`, `prisma/seed/reference/*.json`, `prisma/schema.prisma`
**Size:** M

### T12: Notifications (N1–N3)
**Description:** In-app inbox, web push subscription (VAPID), `notify(userIds, templateKey, params, urgency)`, AR/FR templates, quiet hours per user.
**AC:**
- [ ] A test notification reaches the inbox and, on Android, a push. **Inbox part done** (`e2e/inbox.spec.ts`: sent, pulled into the phone's inbox, marked read). **Push on a real phone not verified:** headless Chromium has no push service; the sender, payload, dead-subscription cleanup and double-dispatch guard are covered by `src/modules/notifications/notifications.int.test.ts`. Check on Android and an installed iPhone at Checkpoint D, with dev VAPID keys in `.env` (see `.env.example`).
- [x] During quiet hours, non-urgent notifications are held and delivered at the end. Urgent ones go through immediately (unit test on the scheduling rule). (`src/modules/notifications/schedule.test.ts`, farm clock including Ramadan's offset; per-user windows in the integration test.)

Notes: held pushes go out when `POST /api/push/dispatch` is called (Bearer `CRON_SECRET`); the host's scheduler must call it every minute (T26). Until then they go out with the next notification's dispatch. Push subscriptions only accept HTTPS endpoints of the browsers' push services (no server-side request to arbitrary URLs). Logout unsubscribes the phone from push.

**Verify:** `pnpm test -- src/modules/notifications`. Manual push on a real Android phone and on an installed iPhone.
**Dependencies:** T10
**Files:** `src/modules/notifications/*`, `src/app/api/push/*`, `src/sw.ts`, `src/app/[locale]/inbox/*`
**Size:** M

### T13: Stock ledger, purchases, supplier credit (S1–S3)
**Description:** Stock items per farm (linked to catalogue products, with lot and expiry for vaccines and medicines), suppliers, purchases as `purchase` movements with amount paid and credit due date, supplier balances, stock on hand = sum of movements. All offline.
**AC:**
- [x] A purchase made offline increases stock after sync. The unpaid part shows in the supplier balance. (`e2e/stock.spec.ts`: 2 t at 4,50 DH/kg with 3 000 DH paid, offline and after reload; the server holds 9 000,00 / 3 000,00 DH exactly.)
- [x] Stock on hand is never stored as an editable number. An adjustment is a movement with a reason. (`stockOnHand` sums the ledger, `checkAdjustment` needs a reason; there is no stock column and no update path.)
- [x] A worker sees quantities but not prices or balances. (Purchases go through `withoutMoney` on pull; `src/modules/inventory/stock.int.test.ts`. The screen shows money only to `stock.manage`.)

Notes: units are integers of a base unit (grams for kg). Purchase amount = quantity × unit price, exact in centimes. Supplier balance = unpaid at purchase; recording later payments to a supplier is left to finance (M2). Stock may go negative when offline records cross; it isn't blocked. A write that touches several records (purchase + movement) is fully undone on the phone if refused.

**Verify:** unit tests for the balance and stock computation. Integration tests for isolation and roles.
**Dependencies:** T11, T7
**Files:** `src/modules/inventory/*`, `src/app/[locale]/stock/*`, `prisma/schema.prisma`
**Size:** M

### T14: Stock valuation and low-stock alerts (S5, S6)
**Description:** Weighted-average cost per item and farm, applied to consumption movements. Low-stock threshold per item triggers a notification.
**AC:**
- [x] The valuation matches a hand-computed example of 3 purchases at different prices and 2 consumptions (unit test). (`src/modules/inventory/domain/valuation.test.ts`: 2 520,00 and 3 080,00 DH charged, 500 kg left worth 2 200,00 DH; rounding never loses a centime.)
- [x] Crossing the threshold sends one notification, not one per movement. (`src/modules/inventory/alerts.int.test.ts`: once per crossing to owners and managers, re-armed by a restock, one alert when two corrections cross at once; mutation-checked.)

Notes: valuation is computed from the ledger on demand (`valuate`), on the server and on the phone; nothing is stored. Each outgoing movement gets its cost, for batches to use (T16, T24). Today only stock corrections can lower stock; consumptions (T16) and vaccine use (T19) must call `alertIfLow` too. Setting a threshold above the current stock shows "Stock bas" on the phone but sends no notification (only a movement crosses). `notify` now also takes `roles`.

**Verify:** `pnpm test -- src/modules/inventory`
**Dependencies:** T12, T13
**Files:** `src/modules/inventory/valuation.ts`, `src/modules/inventory/alerts.ts`
**Size:** S

### ✅ Checkpoint D
- [ ] Reference data offline, push works on real devices, stock and supplier credit correct.
- [ ] Human review.

---

## Phase 5: Flock

### T15: Create batch, placement (B1)
**Description:** Create a broiler batch in a house: strain, placement date, chicks placed, hatchery, delivery note n°, chick unit price, day-old weight, dead on arrival. One open batch per house: checked on the client, enforced on the server as a rejected mutation.
**AC:**
- [x] Creating a batch offline works. Its age counts from the placement farm day. (Placement day = day 0, as in the breeders' tables: `src/modules/flock/domain/batch.test.ts`; `e2e/batches.spec.ts` places offline and reloads.)
- [x] A second open batch in the same house is rejected with a clear message, including when two devices create one offline at the same time. (Checked on the phone; on the server a per-house lock then a check, with a partial unique index as the last line: `src/modules/flock/batches.int.test.ts`, two simultaneous placements → one applied, one `HOUSE_HAS_OPEN_BATCH`; mutation-checked.)

Notes: owners and managers place batches (`flock.manage`); workers see them without the chick price. The server accepts a placement date up to tomorrow's farm day, for phones whose clock runs ahead. One page (`/[locale]/batches`), not `batches/new`: the form opens in place so the page stays the precached shell.

**Verify:** unit test on age computation. Integration test on the uniqueness conflict. e2e create flow.
**Dependencies:** T11, T10
**Files:** `src/modules/flock/{schema,service,index}.ts`, `src/app/[locale]/batches/new/*`, `prisma/schema.prisma`
**Size:** M

### T16: Daily entry with automatic feed consumption (B2, S4)
**Description:** One entry per batch per farm day: mortality + cause, culls, feed (item + kg), water, note. It creates the feed consumption movement automatically. Edits are allowed until closing and are audited. Same-day entries from two devices are merged.
**AC:**
- [ ] A trained user completes an entry in **under 60 s** on a phone. Timed manually with 3 testers. **Not done: needs people.** The screen is one form with zeros as defaults and the farm's first feed preselected; the e2e fills it in a few seconds.
- [x] Saving feed creates exactly one consumption movement. Editing the kg updates that movement, never a duplicate. (The movement takes the entry's id; `src/modules/flock/daily-entries.int.test.ts` and `e2e/daily-entry.spec.ts`: 85 then 90 kg leave 910 kg of 1 000. Clearing the feed removes the movement.)
- [x] Two offline entries for the same day merge into one after sync (integration test). (The entry id is a UUIDv5 of batch + day, the same on every phone; only changed fields are sent; the overwritten value is audited. Also when both arrive at the same moment, under a per-batch lock: mutation-checked.)

Notes: one page, `/[locale]/batches#<id>` opens the day (the path stays the precached shell), not `batches/[id]/today`. Workers can enter the day (`flock.record`). Mortality + culls can never exceed the birds started. A consumption movement is the one movement that changes in place, because the entry it mirrors was edited (audited there). Water is entered in litres and stored in ml.

**Verify:** unit tests for the merge. Integration tests. e2e daily-entry flow in AR and FR.
**Dependencies:** T15, T14
**Files:** `src/modules/flock/daily-entry.ts`, `src/app/[locale]/batches/[id]/today/*`, `prisma/schema.prisma`
**Size:** M

### T17: Weighings and uniformity (B3)
**Description:** Record a sample, as individual weights or as total ÷ count. Compute average and CV% (CV only with individual weights). Compare with the strain standard for that age.
**AC:**
- [x] Average and CV% match a hand-computed sample (unit test).
- [x] The screen shows "x % vs standard" for that age, from the reference curve. Tested with a made-up e2e curve (`e2e/weighing.spec.ts`); real strains show "no standard" until the breeder tables are added (OQ5).

Built as the `flock.recordWeighing` mutation (offline, `flock.record`), `src/modules/flock/domain/weighing.ts`, and a weighing section in the batch's day view (`src/components/weighing.tsx`), not a separate route.

**Verify:** `pnpm test -- src/modules/flock/weighing`
**Dependencies:** T15, T11
**Files:** `src/modules/flock/weighing.ts`, `src/app/[locale]/batches/[id]/weighing/*`
**Size:** S

### T18: KPI engine and batch dashboard (B4)
**Description:** Pure KPI functions (age, birds on hand, mortality %, feed per bird, FCR, EPEF, average daily gain) and the batch dashboard with a growth chart vs the standard. They run on the client from local data.
**AC:**
- [x] Each KPI matches a hand-calculated reference batch (fixture) on days 7, 21 and 35. Every branch is covered (zero birds, no weighing yet…).
- [x] The dashboard works offline and updates right after a daily entry.

Built in `src/modules/flock/domain/kpi.ts` and `src/components/batch-dashboard.tsx`, shown in the batch's day view (`/batches#<id>`, the precached shell), not a separate route. Decisions: mortality and feed per bird use birds started (placed − dead on arrival); FCR, EPEF and daily gain are taken at the last weighing, with feed and deaths up to that day; daily gain counts from the day-old weight when entered, else from 0 g; FCR is unknown until feed is recorded.

**Verify:** `pnpm test -- src/modules/flock/kpi`. e2e: dashboard after 3 entries.
**Dependencies:** T16, T17
**Files:** `src/modules/flock/kpi.ts`, `src/modules/flock/kpi.test.ts`, `src/app/[locale]/batches/[id]/page.tsx`
**Size:** M

### ✅ Checkpoint E
- [x] 10 simulated days of a batch, offline, with KPIs equal to the hand calculation (fixture). (`e2e/checkpoint-e.spec.ts`, 2026-11-18: 10 days and a weighing entered offline; mortality, feed per bird, weight, FCR, EPEF and daily gain equal the hand calculation in the file, before and after an offline reload; online, the 10 days and the weighing reach the server once.)
- [ ] Human review.

---

## Phase 6: Health

### T19: Vaccination plan, reminders, mark as done (H1, H2)
**Description:** Generate the plan from the farm protocol when a batch is created. Send reminders the day before and on the due day. "Mark done" records the date, the lot (picked from stock, which deducts it), the method and who did it.
**AC:**
- [x] A new batch gets the expected items with their due dates (unit test against the protocol fixture). (`src/modules/health/domain/vaccination.test.ts`, with a made-up fixture that is not a schedule; placement day = day 0, across month, year end and leap day. `e2e/vaccination.spec.ts` places offline with the farm's protocol and sees the plan.)
- [x] Marking a vaccine done deducts the vaccine lot from stock. (One consumption movement with the plan line's id, in the same transaction; only from a lot of that vaccine in the batch's farm: `src/modules/health/vaccinations.int.test.ts`; offline, 990 of 2 000 doses in the e2e.)
- [ ] Reminders arrive at the right times and respect quiet hours. **Server part done:** the day before and on the due day, once each, held until the end of each person's quiet hours, none for a vaccination done (integration test with a fixed clock). **Push on a real phone not verified**, as for T12.

Decisions (2026-11-08, taken without asking): the placement form offers the organisation's protocols (the first one preselected, or "Aucun"); the phone sends `health.planVaccinations` right after `flock.placeBatch`, with the protocol's lines as it saw them, so the plan never changes when the protocol is edited later (flock can't depend on health). Reminders are created from the start of the farm day (the day before, then the due day) by the scheduler that already calls `POST /api/push/dispatch` every minute, and go to owners, managers and workers; quiet hours set the hour they arrive (06:00 by default). Doses default to the birds on hand; expired lots aren't offered. "Who did it" is whoever recorded it. One page again (`/batches#<id>`), not `batches/[id]/health`. A batch placed without a protocol has no plan; adding one later is not in M1 yet.

**Verify:** `pnpm test -- src/modules/health`. Manual check of reminder delivery.
**Dependencies:** T18, T12
**Files:** `src/modules/health/{vaccination,schema,service,index}.ts`, `src/app/[locale]/batches/[id]/health/*`
**Size:** M

### T20: Treatments, withdrawal, vet visits (H3–H6)
**Description:** Record treatments (product, dose, start / end, reason, prescriber), compute the withdrawal end date, show the banner on the batch, and keep a vet visit log. Data is stored in the form needed for the M2 ONSSA register.
**AC:**
- [x] Withdrawal end = end date + withdrawal days, using farm days and the longest of overlapping treatments (unit tests). (`src/modules/health/domain/withdrawal.test.ts`: year end, leap day, 0 days, overlaps in either order; the server stores the same end, `src/modules/health/treatments.int.test.ts`.)
- [x] The banner shows until the withdrawal end date, then disappears. (`withdrawalUntil` unit tests: shown on the last day, gone the day after; `e2e/treatment.spec.ts`: no banner for a withdrawal that ended a week ago, the banner after a treatment recorded offline, still there after an offline reload.)

Decisions (2026-11-08, taken without asking): the catalogue has no medicines yet, so the withdrawal days are typed from the label or the prescription on each treatment, required, never defaulted, and stored with the treatment (with its computed end) so the ONSSA register (M2) and the sale block (T21) read what was recorded. The withdrawal runs **through** its end day: a sale is allowed from the day after (⚠️ OQ4, for the vet). A treatment takes its medicine from a medicine lot of the batch's farm (S4, one consumption movement with the treatment's id, dated on its start day); it may still be running (end in the future) but must have started by today. Vet visits are per batch (date, vet, notes), like the rest of the batch's health. Owners, managers and workers can record both: a treatment only adds a withdrawal. Treatments and visits are not editable yet. One page again (`/batches#<id>`).

**Verify:** `pnpm test -- src/modules/health/withdrawal`. e2e banner.
**Dependencies:** T19
**Files:** `src/modules/health/{treatment,withdrawal}.ts`, `src/app/[locale]/batches/[id]/health/*`
**Size:** M

### ✅ Checkpoint F
- [ ] A vet reviews the default protocol and the withdrawal behaviour (OQ4). Corrections are applied.
- [ ] Human review.

---

## Phase 7: Sales & closing

### T21: Buyers and live-bird sales (V1–V3, B5)
**Description:** Buyers, and live-bird sales with:
- farm and buyer weights (weighing gap), price per kg, payment method, cheque / bill details;
- thinning, which lowers birds on hand;
- a **hard block while a withdrawal period is running**, checked on the client and on the server.

**AC:**
- [x] A sale during withdrawal is refused with a translated explanation. This includes a sale created offline and pushed later. (Server: `WITHDRAWAL_IN_PROGRESS` for a sale dated on any day of the withdrawal, its last day included, whenever it arrives, with nothing written: `src/modules/sales/sales.int.test.ts`. Phone: the same rule from `health/schema`, `e2e/sales.spec.ts`.)
- [x] Amount = weight × price/kg, in integer centimes. The weighing gap is shown in kg and %. (`src/modules/sales/domain/sale.test.ts`: half up, bigint, no float; gap = farm − buyer, as a % of the farm weight. Shown live in the form and on each sale.)
- [x] Partial sales reduce birds on hand and keep the batch open. (Flock's `SoldBirds` ledger, written by sales with the sale's id; daily entries and later sales can't exceed what is left; KPIs count sold birds out of birds on hand, not as dead, and their weight in the FCR.)

Decisions (2026-11-08, taken without asking): flock owns birds on hand, and sales can't be one of its dependencies, so a sale tells flock through `recordBirdsSold` (like health → inventory for stock); the phone keeps the same `soldBirds` records. The withdrawal is checked on the **sale's day**, and a treatment counts from its start day (a sale made before the treatment began is allowed, also when it syncs after the treatment; this also fixes T20's rule, which ignored the start). The amount uses the farm weight; the buyer weight only gives the gap. Payment: cash, cheque, bill of exchange, transfer, credit; cheque and bill need a number and a due date; "amount received now" is typed, never assumed. Only owners and managers record or see sales (prices); workers see birds on hand go down. The sale form is on the batch screen (`/batches#<id>`), with a new buyer created inline as for suppliers; no separate `/sales` page until receivables (T22). Sales are not editable yet.

**Verify:** unit tests on amounts and the gap. Integration test for the server-side block. e2e sale flow.
**Dependencies:** T20, T18
**Files:** `src/modules/sales/*`, `src/app/[locale]/sales/*`, `prisma/schema.prisma`
**Size:** M

### T22: Receivables and due-date reminders (V4)
**Description:** List unpaid amounts per buyer with due dates. Record later payments. Remind on cheque and bill due dates.
**AC:**
- [x] The balance per buyer equals sales − payments (unit test). (`src/modules/sales/domain/receivables.test.ts`; the server refuses a payment above the balance under a per-buyer lock, `src/modules/sales/receivables.int.test.ts`; offline payments in `e2e/receivables.spec.ts`.)
- [ ] A reminder is sent on the due date of each cheque or bill. **Server part done:** one notification per cheque or bill, from the start of its due day, to owners and managers, held by quiet hours (integration test with a fixed clock). **Push on a real phone not verified**, as for T12 and T19.

Decisions (2026-11-09, taken without asking): payments are per buyer, not per sale (balance = what sales left unpaid − later payments), with no allocation to sales yet; the list shows each owing buyer with all their cheques and bills and due dates. A payment can't exceed the balance or be in the future. The reminder goes out on the due day whether or not a payment was recorded (the cheque still has to be cashed). `sales` now depends on `notifications` (CAPABILITY-MAP and lint rule), like every other module that reminds. One page, `/receivables` (precached, offline), linked from the dashboard for owners and managers.

**Verify:** `pnpm test -- src/modules/sales/receivables`
**Dependencies:** T21, T12
**Files:** `src/modules/sales/receivables.ts`, `src/app/[locale]/sales/receivables/*`
**Size:** S

### T23: Printable origin document (V5)
**Description:** A printable page per sale, in AR or FR: farm identity and ONSSA authorization, batch, birds, weight, date, buyer, signature box. It uses print CSS, with no PDF library in M1.
**AC:**
- [x] It prints on A4 in both locales with no layout break, RTL included. (`e2e/origin.spec.ts`: print media at A4 width, nothing wider than the page, one A4 page per document in FR and AR; the PDFs it saves in `test-results/` were checked by eye: the Arabic one is right to left, with codes kept in their order.)
- [x] It contains every field listed in this task's description. (Same test, in both locales, offline: farm name, address, ONSSA authorization and expiry, batch house, strain, placement and age, sale date, birds, total and average weight, buyer name, type and phone, two signature boxes, the document number and the law reference.)

Decisions (2026-11-09, taken without asking): built from the phone's own records, so it prints offline (`/origin#<sale id>`, precached), not a server page under `sales/[id]`. Each sale on the batch screen links to its document in French and in Arabic, whatever the screen's language (the language switcher drops the `#`). The producer is identified by the farm (name, address, ONSSA): the legal entity's name isn't on the phone yet. No prices on the document: an abattoir needs origin, not the deal. Print CSS is two rules in `globals.css` (A4 page, black on white in dark mode), no separate stylesheet.

**Verify:** manual print preview in AR and FR. Snapshot test of the content.
**Dependencies:** T21
**Files:** `src/app/[locale]/sales/[id]/origin/page.tsx`, `src/styles/print.css`
**Size:** S

### T24: Batch closing and cost per kg (B6)
**Description:** Automatic close when birds on hand reach 0, or manual close with a reason. Lock the final KPIs. Cost per kg sold = (chicks + valued consumptions + other batch costs) ÷ kg sold. Add a simple "other cost" entry on the batch (electricity, labour…) until finance arrives in M2.
**AC:**
- [x] The last sale closes the batch automatically. Afterwards, entries are read-only. (Server: `src/modules/flock/closing.int.test.ts` and `src/modules/sales/sales.int.test.ts`; after closing, daily entries, other costs, sales and a second close are refused with `BATCH_CLOSED`, as are weighings and health records through the same status. Phone: `e2e/closing.spec.ts`, offline: the last sale closes it at once, every form disappears, its sales keep their origin documents.)
- [x] Cost per kg matches the reference fixture (unit test). (`src/modules/flock/domain/closing.test.ts`, the reference batch of the KPI tests by hand; end to end 2,58 DH/kg in the integration test and the e2e.)
- [x] The house becomes free for a new batch. (Same tests: a new batch is placed in the house right after.)

Decisions (2026-11-09, taken without asking): only the sale of the last birds closes a batch by itself; deaths that bring birds on hand to 0 don't, because closing can't be undone and a mistyped daily entry would lock the batch: the owner or manager closes it by hand, with a reason (also with birds left, e.g. a sanitary cull). The server locks the figures on the batch when it closes: kg sold (farm weight), total cost and cost per kg, with every chick placed paid for (dead on arrival included), consumptions valued at each item's weighted average cost (each consumption movement now records its batch), and the other costs. A batch with nothing sold has a total cost but no cost per kg. Workers see the batch closed and kg sold, not the costs; other costs are entered by owners and managers. The phone shows the batch closed at once and the locked figures after the next sync; the final KPIs are those of the last records, unchanged since nothing can be added. One page again (`/batches#<id>` shows the closed batch's summary), not `batches/[id]/close`.

- [x] Reopening, 2026-11-25 (#275, SPEC B6, decided default, to review): the owner alone (`finance.manage`) can reopen a closed batch with a reason, fix it and close it again. It is refused when the house was cleaned out after the closing, has a newer or an open batch, the pullets were transferred, or the closing's month is locked or its year closed. Finance drops the batch's frozen shares; a reopen posts nothing, each later correction posts its own reversal.

**Verify:** `pnpm test -- src/modules/flock/closing`. e2e full lifecycle.
**Dependencies:** T21, T14
**Files:** `src/modules/flock/closing.ts`, `src/app/[locale]/batches/[id]/close/*`
**Size:** M

### ✅ Checkpoint G
- [x] Full M1 e2e passes in `ar` and `fr` on a mobile viewport, with an offline segment (SPEC §9.2). (`e2e/m1-journey.spec.ts`, once per language on the Pixel 7 profile, labels read from `messages/<locale>.json`: an owner signs up, then offline places a batch, enters 3 days, weighs, marks the vaccine done, reloads from the service worker; back online the server has it all, and a second phone signed in to the same account shows the same birds on hand, weighing and vaccine. Passed in both languages on 2026-11-10. The rest of the e2e suite, French only, passed on 2026-11-09.)
- [ ] Human review.

---

## Phase 8: Pilot readiness

### T25: Security review and performance budget
**Description:**
- Run the `security-and-hardening` review: OTP, sessions, tenant isolation, input validation, dependency audit. Fix the high findings.
- Measure the JS budget (≤ 200 KB compressed for the shell) and the daily-entry interactivity (< 3 s with Fast 4G) on a real mid-range Android phone.

**AC:**
- [x] No open high-severity security findings. (`docs/t25-security-and-performance.md`: the one high finding, a phone-chosen treatment id overwriting another stock movement, is fixed with a regression test. Two medium and three low findings remain open, for T26.)
- [x] Both performance budgets are met, or a written exception has been approved. (Emulated Pixel 7, Fast 4G, 4× CPU, `docs/t25-security-and-performance.md`. JS of the daily-entry shell: 232.8 → **197.5 KB** gzip after ADR-009, which keeps Zod off the screens, and lazy sections on the batch screen. Login: 155.5 KB. Daily entry usable in 1.78 s cold and 1.05 s warm. Lighthouse on the production image, 2026-12-28: 100 in accessibility, best practices and SEO on five screens, without the performance category. **A real-phone measurement is still owed**, with the device, before the pilot.)

**Verify:** review report in `docs/`. `pnpm build` output. Lighthouse report.
**Dependencies:** Checkpoint G
**Files:** depends on findings
**Size:** M

### T139: Dependency advisories
**Description:** Clear the advisories `pnpm audit` reports, all in transitive dependencies, with the smallest safe change: a patch or minor upgrade of the direct dependency first, otherwise an override inside the major the parent asks for.

**AC:**
- [x] `pnpm audit` reports none, 2026-12-28 (branch `chore/t139-dependency-advisories`). Before: `8 vulnerabilities found`, `Severity: 1 low | 2 moderate | 3 high | 2 critical`. After: `No known vulnerabilities found`. No direct upgrade inside the current majors fixes any of them, so seven new overrides in `pnpm-workspace.yaml` and one raised (typescript-estree's minimatch): cross-spawn 7.1.2, mysql2 3.27.0, vite 7.3.8, semver 6.3.2 and 7.8.6, minimatch 11.0.28. None is loaded by the running server with outside input. Table, paths and when each override can go: [docs/dependencies.md](../docs/dependencies.md).
- [ ] The full CI (build, service-worker and PWA e2e) on the change; `pnpm audit` is not a CI step.

**Files:** `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `docs/dependencies.md`
**Size:** S

### T26: Pilot deployment
**Description:** Deploy staging and pilot environments with the hosting chosen in OQ1 (ADR-007 superseded). Plug in the production OTP provider (OQ2), set up backups, add a demo-farm seed, and write a one-page quick guide in AR and FR. Since 2026-11-24 the client demo runs on Vercel + Supabase with synthetic data and password login (ADR-015, ADR-016); the AC below that are still open are the owner's or the real host's.
**AC:**
- [ ] Captcha (ALTCHA candidate) before every code request, verified server-side and single use (poultry-auth §0.8), and `TRUSTED_PROXY_HOPS` set for the chosen host so the IP and subnet limits apply. Deferred from T5 on 2026-10-28; required before real SMS are sent. Until both exist, anyone who knows a farmer's number can use up that number's verify budget (10 / h) and block their login, or spend the global SMS cap (security review of PR #6).
  - [x] Captcha part, 2026-11-20 (branch `feat/login-captcha`): self-hosted ALTCHA (`altcha-lib` 2.9.0) on `POST /api/auth/request-code`, challenge from `GET /api/captcha/challenge`, solved in the browser with no puzzle (`src/components/captcha-field.tsx`), single use (`CaptchaUse`). A request without a solved captcha gets `400 errors.CAPTCHA_REQUIRED` and spends no per-number or global budget (`src/lib/security/captcha.int.test.ts`). The e2e suite logs in through the real captcha on the production build. Difficulty `CAPTCHA_MAX_NUMBER` (default 50); **not yet timed on a real low-end Android**.
  - [x] Adaptive captcha on `verify-code`, 2026-11-22 (branch `feat/t26-verify-captcha`): from the 3rd consecutive failure per number or IP (`verifyFailures` policy, reset by a success), a request without a solved, unused captcha gets `400 errors.CAPTCHA_REQUIRED` and spends no per-number verify budget; the code step then shows the captcha field (`src/lib/security/captcha.int.test.ts`, `e2e/login.spec.ts`).
  - [ ] `TRUSTED_PROXY_HOPS` for the chosen host (tied to OQ1): until then the IP and subnet limits, and the per-IP failure count, don't apply. On Vercel (#264) the client address comes from `CLIENT_IP_HEADER=x-vercel-forwarded-for`, which the production start check accepts instead; the owner still sets it in the Vercel variables.
- [ ] An alert (not just a log line) when the global SMS cap reaches 50 %.
  - [x] Software part, 2026-11-24 (branch `fix/scheduler-and-sms-alert`): crossing 150 of the 300 codes / h writes one error-level line `{"level":"error","alert":"sms_cap_50","count":150,"cap":300,"windowSec":3600}` through `alertOps()` (`src/lib/ops/alert.ts`), numbers only, no phone or IP; reaching all 300 writes `"alert":"sms_cap_100"` the same way (poultry-auth `references/rate-limiting.md`: alert when the global limiter is hit). A marker hit per event under the limiter's per-policy lock makes each one once per window across instances, even when the sliding window dips under 50 % and crosses back (`src/lib/security/rate-limit.int.test.ts`).
  - [x] Webhook sender, 2026-11-25 (#263, branch `feat/retention-and-alerts`): `alertOps()` also POSTs the event to `OPS_ALERT_WEBHOOK_URL` when it is set (Slack, Discord or any JSON webhook; 3 s timeout, in `after()`, never throws, never logs the URL), and a failed scheduler step raises `scheduler_failed` (`src/lib/ops/alert.test.ts`).
  - [x] Email sender, T136, 2026-12-28 (branch `feat/t136-ops-alert-email`): with `OPS_ALERT_SMTP_URL`, `OPS_ALERT_EMAIL_TO` and `OPS_ALERT_EMAIL_FROM` set, `alertOps()` also emails the event (`nodemailer` 11.4.1, loaded only on send): subject `Ops alert: <event>`, plain-text body with the webhook's text and JSON. Same guarantees as the webhook (in `after()`, each SMTP step bounded to 3 s, never throws, a failure logs the error code only, never the URL, host, user or an address); webhook and email are independent. Production refuses to start on a half-set group (`src/lib/env.ts`). Tests: `src/lib/ops/alert.test.ts`, `src/lib/env.test.ts`.
  - [ ] **Needs owner:** the webhook URL, or for email an SMTP address with its user and password (`OPS_ALERT_SMTP_URL`), a sender the account may send from (`OPS_ALERT_EMAIL_FROM`) and a recipient (`OPS_ALERT_EMAIL_TO`). Until then the host's log alerting must match `"alert":"sms_cap_50"`, `"alert":"sms_cap_100"` and `"alert":"scheduler_failed"`.
- [ ] The pilot farm owner and a worker log in on their own phones and complete the first daily entry.
- [ ] A daily backup runs and has been restored once as a test.
  - [x] Scripts and CI drill, 2026-11-24 (branch `feat/backup-restore`, `docs/backup.md`): `scripts/backup.sh` (pg_dump, gpg AES256, 7 daily + 4 weekly), `scripts/restore.sh`, and `scripts/backup-drill.sh`, which the `backup-drill` CI job runs: row counts, `StoredFile` hashes and `prisma migrate status` match after the round trip.
  - [ ] On the host (tied to OQ1): the cron line, off-site copies, passphrase custody, and one real restore, timed.

Done ahead of the host choice (2026-11-11, branch `feat/t26-pilot-hardening`): the T25 findings S2 ("log out all my devices"), S4 (int4 bounds), S5 (a role change clears money from the phone) and S7 (`@serwist/turbopack` is a runtime dependency). Still open from T25 and tied to the host: brotli.

Also done without the host (2026-11-14; OQ1 hosting and OQ2 SMS set aside by the product owner, branch `feat/t26-pilot-prep`):
- [x] Content-Security-Policy (T25 S3), without nonces so the offline shells stay static: inline scripts are allowed, everything else is this origin only (`next.config.ts`, `e2e/login.spec.ts`).
- [x] JS size check in CI: `e2e/budget.spec.ts` fails if `/fr/login` or `/fr/batches` loads more than 200 KB of compressed JS (now 147.8 and 191.3 KB, after precompiling the messages on 2026-11-23; `docs/t25-security-and-performance.md` §2).
- [x] Demo farm: `pnpm db:seed:demo` (after `pnpm db:seed`) creates a demo owner (`DEMO_PHONE`, default +212600000099), a farm, two houses, stock and a 21-day batch with daily entries and two weighings, through the app's own mutations. Made-up figures, demo only. Rewritten on 2026-11-25 (#272): see "The demo path" in "Pilot readiness" at the top.
- [x] Quick guides: `docs/quick-guide-fr.md`, `docs/quick-guide-ar.md` (the Arabic one needs a native review).
- [x] Production start check, 2026-11-24 (#256, branch `feat/production-env-guard`): with `NODE_ENV=production` the server refuses to start, and exits with code 1, on a missing `DATABASE_URL`, a non-https `APP_ORIGIN`, a missing, placeholder or short `BETTER_AUTH_SECRET` or `CAPTCHA_HMAC_KEY`, `CAPTCHA_DISABLED`, an unset `TRUSTED_PROXY_HOPS`, a half-set VAPID pair or `OTP_CONSOLE_SINK`; it warns on `TRUSTED_PROXY_HOPS=0` and on no `CRON_SECRET` (`src/lib/env.ts`, `src/lib/env.test.ts`). `GET /api/health` answers 200 `{status:"ok"}` or 503 `{status:"unavailable"}` from a `SELECT 1`, no auth, no details (`src/app/api/health/health.int.test.ts`). A request error writes one JSON line with the path without query, method, error name and digest, never a body or a header (`src/instrumentation.test.ts`). `.env.example` lists every variable the code reads.
- [x] Export and deletion of an organisation's data, 2026-11-24 (#255, branch `feat/organization-export`, law 09-08, [docs/data-requests.md](../docs/data-requests.md)): `pnpm org:export`, `pnpm org:left` and `pnpm org:delete` (refused until the organisation left 30 days ago and its exact name is typed), keeping the books and their supporting documents 10 years (law 9-88, art. 22). The retention defaults and the text are **to review** by the owner and a lawyer.
- [x] CI on every push to `develop`, 2026-11-24 (#117): `.github/workflows/ci.yml` runs on `main` and `develop`; PRs target `develop`, `main` is production.
- [x] Scheduler, 2026-11-24 (branch `fix/scheduler-and-sms-alert`): `POST /api/push/dispatch` runs each of its eight steps (six reminders, postings, pushes) even when one throws, logs `{"level":"error","scheduler":"<step>","error":"<error name>"}`, and answers `{ok, failed}`, with 500 when a step failed so the host's scheduler alerts (`src/app/api/push/dispatch.int.test.ts`).
- [x] Auth audit (poultry-auth §6), 2026-11-23 (branch `feat/auth-audit`): a new `AuthEvent` table owned by identity holds one row per request for code requested (eligible or not), verify failure (with a reason), login, logout, rate-limit block (request-code, verify-code, captcha challenge) and captcha failure (request-code, verify-code). Each row keeps the user id when known, the masked phone, the /24 or /64 subnet (none without `TRUSTED_PROXY_HOPS`) and the user agent, cut to 256 characters. It never holds a code, session id or captcha payload. Not in `AuditEvent`, because these events happen before any organisation is known and `AuditEvent` is per organisation (ADR-006). Invitation, membership and session-revoke events stay there. A failed write is logged and never changes the answer (`src/modules/identity/auth-events.int.test.ts`). Kept 12 months since #263 (decided default, to review). Still open: an "invitation expired" event, because nothing acts when an invitation expires (it is just ignored).

Also done without the host (2026-11-24 and 25, all merged into `develop`):
- [x] Retention, 2026-11-25 (#263, `src/ops/retention.ts`, [data-requests.md](../docs/data-requests.md)): a daily scheduler step purges `AuthEvent` after 12 months, read notifications after 90 days (unread after 1 year), farm-operation audit events after 5 years; the sync log and the ledger are never purged. Decided defaults, to review; ADR-006 and ADR-007 amended. Prisma errors no longer carry personal data (`src/lib/db.ts`).
- [x] A left organisation, 2026-11-24 (#262): read-only for its 30 days (`ORGANIZATION_LEFT`), a notice on the dashboard, and `pnpm member:export` / `pnpm member:delete` for one member's request.
- [x] Docker, 2026-11-24 (#258, [deploy.md](../docs/deploy.md)): production image, release step (`prisma migrate deploy` and the idempotent seed), `HEALTHCHECK`, the service worker revision from `BUILD_ID`, a CI job that builds the image.
- [x] Password login, 2026-11-24 (#271, ADR-015), with the reset forgetting devices (#276) and the sign-in scope remembered before the first page (#282).
- [x] Vercel + Supabase, 2026-11-25 (#264, #267, [deploy-vercel-supabase.md](../docs/deploy-vercel-supabase.md)): pooled and direct database URLs, TLS checked against Supabase's CA (`DATABASE_CA_CERT`), row level security on every table, uploads capped at 4 MiB, a daily Vercel Cron, region `cdg1`, a service worker revision per deployment. Decided defaults, to review.
- [x] CNDP drafts and the demo banner, 2026-11-25 (#265): [docs/cndp/](../docs/cndp/README.md) (declarations of the farm and of the publisher, the art. 23 contract, the art. 5 notices), [ADR-016](../docs/decisions/ADR-016-hosting-and-transfers.md), and `DEMO_MODE=1`.
- [x] Demo seed and script, 2026-11-25 (#272, #279): `pnpm db:seed:demo` writes 406 records through the sync push into two organisations; [demo-script-fr.md](../docs/demo-script-fr.md) was rehearsed on a production build and the 8 things the rehearsal found are fixed.
- [x] The a11y guard (#273), the ONSSA checklist and notifiable diseases card (#266) and the UI follow-ups (#270).

Waiting on the owner: see "Pilot readiness" at the top (Vercel variables, release PR #269, the CNDP filing, the reviews, the real devices; for real data a host under ADR-016, the backup cron and a real restore, brotli, the alert webhook, and the pilot farm's first day). Password login (ADR-015, 2026-11-24) removed OQ2 from the path to the pilot: the real SMS sender is needed only to turn SMS code login back on.

**Verify:** smoke test on production. Backup restore drill.
**Dependencies:** T25, **OQ1 resolved** (OQ2 no longer blocks login: ADR-015)
**Files:** deployment config (depends on the host), `docs/quick-guide-ar.md`, `docs/quick-guide-fr.md`
**Size:** M

### T140: Tests for implemented behaviour no test asserted (traceability audit, section B)
Tests only, 2026-12-28 (branch `test/t140-untested-requirements`). Each new test was seen failing with the guarded line broken.
- [x] B1, B2 (X3, F3, F4, CX2): every registered sync mutation pushed in another organisation's scope against this one's record, refused with `NOT_FOUND`, nothing written; mutations that name no record are allowlisted with their reason, so a new one fails until it is added. `src/app/api/sync/isolation.int.test.ts`. House edit applied, audited, refused for a worker and another organisation: `farm-registry/farms.int.test.ts`.
- [x] B3, B6 (M2 §8 criterion 1, FN6): the posting property also generates daily entries (feed, deaths, culls), stock adjustments, attendance, advances, pay validation and wages; daily entries and stock adjustments post no entry. `finance/pipeline.int.test.ts`.
- [x] B4, B5 (M6 §8 criterion 1): the random close property adds loans (accrued interest, reversed in the next opening), runs each close twice (the second posts nothing) and checks that opening reversals were posted. `finance/year-close.int.test.ts`.
- [x] B11 (FC2): the year close waits for a subsidy clearing still due. `finance/subsidy-clearing.int.test.ts`.
- [x] B25 (FC2): one accrued-interest entry for two confirmed loans, a draft loan left out. `finance/accrued-interest.int.test.ts`.
- [x] B7 (CX4): audit rows for a document created, a scan attached, a rodent check and its proof. `src/app/api/files/files.int.test.ts`.
- [x] B8 (I2): a session lasts 30 days and is pushed back 30 days when used a day or more later. `identity/login.int.test.ts`.
- [x] B9 (SPEC-m5 PA5): the accountant is refused `eggs.record`, `biosecurity.record` and `documents.manage`, in the table and on the push. `src/lib/permissions.test.ts`, `src/app/api/sync/partners.int.test.ts`.
- [x] B10 (WF12): a worker's own check-in refused once the month's pay is validated. `workforce/attendance.int.test.ts`.
- [x] B12, B29 (SPEC-m3 R5, CQ9): one strain « non précisée » per production type and only the documented strains; the five vaccine types. `reference-data/seed.test.ts`.
- [x] B13 (SPEC-m3 X5): no migration drops or renames a column, but the M1 one allowlisted. `migrations.test.ts`.
- [x] B21 (DC4, PL4): document and placement reminders reach managers too. `documents/reminders.int.test.ts`, `planning/reminders.int.test.ts`.
- [x] B26 (DC2, D4): a file download carries `X-Content-Type-Options: nosniff` and is an attachment. `src/app/api/routes.int.test.ts`.
- Not in this task (they need a screen, e2e task): B14–B20, B22–B24, B27, B28, B30–B32.

### T142: Screen flows tested only below the screen
**Description:** One e2e assertion per flow of the traceability audit (section C, and B14–B20, B22–B24, B27, B28, B30–B32) that would fail if the screen stopped doing it. Existing specs extended where the screen has one; arranged through `pushAs`, acted and asserted through the screen. Branch `test/t142-screen-flows`, 2026-12-28.
**AC:**
- [x] C1 egg withdrawal block: `e2e/eggs.spec.ts` "an egg sale that would draw withheld eggs is refused until they are discarded".
- [x] C2 closing by hand with a reason: `e2e/closing.spec.ts` "the owner closes a batch by hand with a reason; the summary shows it".
- [x] C3 cause of death and culls: `e2e/daily-entry.spec.ts`, the Arabic test (cause, culls, the over-count refusal, the server row).
- [x] C4 cheque remitted then cashed, C7 cheque details on the sale form, C26 credit past the limit pending, C30 buyer address and destination: `e2e/receivables.spec.ts` "a cheque typed on the sale form is remitted then cashed; a manager's credit past the limit waits for the owner".
- [x] C5 placement debt paid on `/treasury`: `e2e/treasury.spec.ts`, test 2 (a cash box refused for a transfer, then paid in cash).
- [ ] C6 expenses and purchases: cancelling a quick expense, `e2e/expenses.spec.ts` "a quick expense is cancelled; one in a locked month is refused and /sync says why"; cancelling a purchase, `e2e/stock.spec.ts` "a medicine with its lot, …". Left: correcting a quick expense, `test.fixme` "a quick expense is corrected in its own form, on a phone": the correction form is 614 px wide on a 412 px phone (`src/components/expenses.tsx`, other work in flight there).
- [x] C8 stock correction, C9 lot and expiry: `e2e/stock.spec.ts` "a medicine with its lot, a stock correction, and a purchase cancelled unless its stock was used".
- [x] C10 a placement correction accepted, the new age shown: `e2e/batches.spec.ts` "the placement correction is refused offline after a vet visit or a treatment" (its end).
- [x] C11 reopening a closed year: `e2e/year-close.spec.ts` "the owner runs the close, closes the year, …" (its end, T145).
- [x] C12 FEC download, C25 the accountant downloading an export (the year's FEC, not the monthly zip), B15 « provisoire »: `e2e/books.spec.ts` "a full-books entity sees its draft income statement and balance sheet".
- [x] C13 laying hens at the close: `e2e/eggs-at-close.spec.ts` "the owner types a laying flock's laying life and cull value at the close, and reads its depreciation"; the simplified method refused without the agricultural chart, `e2e/accounting-settings.spec.ts` "the owner changes the accounting choices until the year has an entry" (T145).
- [x] C14 home consumption « à valoriser »: `e2e/consumption.spec.ts` "a home consumption « à valoriser » holds the year close until the owner prices it on the batch's sales" (T145).
- [x] C15 exceptional mortality flag, C35 water ÷ feed: `e2e/daily-entry.spec.ts` "the day's entry works offline; …".
- [x] C16 subsidy reception: `e2e/subsidies.spec.ts` "the owner records a subsidy with the asset it finances, …" (granted first, received later, T145).
- [x] C17 an asset bought on credit paid later: `e2e/assets.spec.ts` "the owner pays later for an asset bought on credit; more than is owed is refused" (T145; the refused sheet's reset is a `test.fixme`, see T145).
- [x] C18 labour rules on `/staff`: `e2e/pay.spec.ts` "with the labour rules typed, the pay shows the contributions, the SMAG warning and an advance still owed" (T145).
- [x] C19 attendance edit refused after pay validation (and B10): `e2e/attendance.spec.ts` "after the month's pay is validated, a check-in and an attendance change are refused and /sync says why" (T145).
- [x] C20 a routine edited and stopped, a one-off task cancelled: `e2e/tasks.spec.ts` "a routine and a one-off task added offline …".
- [x] C21 an employee edited and marked as left: `e2e/staff.spec.ts` "an employee added offline survives a reload and syncs once".
- [x] C22 unticking a task, B30 the notifiable-disease card for a worker: `e2e/my-tasks.spec.ts` "a worker sees their own tasks, …".
- [x] C23 the vet recording a treatment, C29 its route and prescription number, B9 the accountant records nothing: `e2e/partners.spec.ts`.
- [x] C24 a planned batch edited and another cancelled: `e2e/planning.spec.ts` "batches planned offline show overlaps …".
- [x] C27 a budget linked to a batch: `e2e/threshold.spec.ts` "the dashboard warns from 90 % of the 5 M DH threshold, …" (its end, T145).
- [x] C28 farm register fields, C31 farm and house edit with GPS, C33 dead-on-arrival claim threshold: `e2e/farms.spec.ts` "the owner edits a farm's GPS, register fields and claim threshold, and a house".
- [x] C32 quiet hours: `e2e/inbox.spec.ts` "a test notification reaches the inbox and can be marked read" (its end, T145).
- [x] C34 the weighed-egg sample: `e2e/eggs.spec.ts` "egg collections offline: two a day, one corrected, synced".
- [x] C36 reopening offline: `e2e/reopen.spec.ts` "the owner reopens a closed batch, fixes its last sale and it closes again" (offline now, with the phone's refusal of a house that had a batch since, T145).
- [x] C37 MT940 import: `e2e/bank.spec.ts` "an imported line absent from the books opens its form prefilled" (its start, T145).
- [x] Already covered: the withdrawal block on live-bird sales by `e2e/sales.spec.ts`; a manual entry in a locked month by `e2e/period-lock.spec.ts`; the cash deposit transfer by `e2e/treasury.spec.ts` test 3. Added: a quick expense in a locked month refused, shown on `/sync` (`e2e/expenses.spec.ts`).
- [x] B14 last sync time: `e2e/expenses.spec.ts` "a quick expense is cancelled; …" (on `/sync`).
- [x] B16 register page numbers, B17 register order and blank lines: `e2e/register.spec.ts` "a batch's register prints offline, in French and in Arabic" (T145; B16 read from the print style sheet, the PDF's text is not parsed).
- [x] B18 a worker kept off `/inspection`: `e2e/compliance-worker.spec.ts`.
- [x] B19 clean-out screen and the farm's rule, B20 downtime end date: `e2e/cleanout.spec.ts` "clean-out steps are marked offline, the downtime counts, and an early placement warns" (T145).
- [x] B22 the cooperative notice: `e2e/accounting-settings.spec.ts` "a cooperative's accounting settings say its chart is not available yet"; B23 FN17 wording: `e2e/threshold.spec.ts` (as C27); B24 old batch costs read-only: `e2e/closing.spec.ts` "selling the last birds offline closes the batch; …" (T145).
- [x] B27 only today's visits: `e2e/visitors.spec.ts`.
- [x] B28 the inspection checklist's two info lines: `e2e/inspection.spec.ts`.
- [x] B31 price history newest first: `e2e/prices.spec.ts`.
- [ ] B32 cash withdrawn from the bank. Left: moot until audit A1 (the withdrawal row) is built.

### T144: Two screen defects the T142 tests found
Branch `fix/t144-expense-correction-width`, 2026-12-28.
- [x] A quick expense's correction form was wider than the phone (right edge at 614 px on 412 px in French, 540 px wide in Arabic, past the left edge), its save button sometimes covered. Cause: the form's wrapper is a flex item of the expense's `flex-wrap` row (`src/components/expenses.tsx`), and a flex item is never narrower than its content by default: here the « Nature » select, as wide as its longest category name. Fix: `min-w-0` on the wrapper; the wide layout measured unchanged at 1 280 px. Guards: `e2e/expenses.spec.ts` "a quick expense is corrected in its own form, on a phone" (was `test.fixme`, T142 C6), in French and in Arabic; and the a11y sweep (`e2e/a11y.spec.ts`, reflow at 320 px "closed and opened"), which missed it twice: the « Corriger » button was not a disclosure (`aria-expanded={false}` now, as « Placer un lot » in `batches.tsx`), and `openScreen` (`e2e/screens.ts`) returned before the rows came from the phone's storage (it now waits for one, as for a batch's details). Without the fix it now fails on `/fr/expenses` (614 px) and `/ar/expenses` (569 px). `e2e/no-overflow.spec.ts` opens screens by URL only, at 412 px. Same pattern measured at 412 px with the form open, both languages: the stock threshold form (`stock.tsx`, 354 px wide, right edge 383) and a sale's price correction (`sales.tsx`, 348 px, right edge 380) fit; the other list screens' edit forms are in a sheet or in a column, not in a `flex-wrap` row.
- [x] A refused sheet on `/treasury` came back empty (a cash box chosen for a transfer payment: everything typed again). Cause: React resets a form once the function passed as its `action` has run, whatever it returned (`TreasuryForm`, `src/app/[locale]/(app)/treasury/pay-form.tsx`, the only user of it). Fix: the form is sent from `onSubmit` inside `startTransition` (react.dev, `<form>` "Other ways to control form resets"), so React does not reset it; a saved sheet still closes and opens empty, and `action` stays so that, before hydration, the browser does not send the form itself. A refused submit keeps its hidden `id`, as before (no refresh on a refusal), and the retry is accepted. Guard: `e2e/treasury.spec.ts` test 2, the placement payment refused then corrected in its one wrong field.

### T145: The T142 screen flows left
Branch `test/t145-screen-flows-rest`, 2026-12-29. Only `e2e/` and this file changed.
- [x] Added (ticked in T142 above): C11 year reopened (`year-close`), C13 laying hens' life and cull value and the simplified method's refusal (`eggs-at-close`, `accounting-settings`), C14 « à valoriser » holding the close (`consumption`), C16 subsidy granted then received (`subsidies`), C17 an asset's debt paid later (`assets`), C18 labour rules (`pay`), C19 + B10 refusals after the pay month (`attendance`), C27 + B23 a budget linked to the open batch and the FN17 wording (`threshold`), C32 quiet hours (`inbox`), C36 reopening offline and its phone refusal (`reopen`), C37 MT940 import (`bank`), B16 + B17 register order, blank lines and page numbers (`register`), B19 + B20 the farm's downtime rule and end date, the warning that never blocks (`cleanout`), B22 the cooperative notice in French and Arabic (`accounting-settings`), B24 an old other cost read-only and counted in the cost per kg (`closing`).
- [x] (fixed by T147) Defect, `test.fixme` "a refused asset payment keeps what was typed" (`e2e/assets.spec.ts`): after « Ce paiement dépasse ce qui est dû au fournisseur. » the « Payer la dette » sheet comes back empty (« Montant payé » expected "50 000", received ""). Same cause as T144's `/treasury` sheet: `AssetActionForm` passes a function as the form's `action` (`src/app/[locale]/(app)/assets/form.tsx:196`), so T144's "the only user of it" no longer holds.
- Left: C6 (correcting a quick expense) is T144's; B32 has no screen yet (audit A1). B16 checks the print style sheet's `@bottom-center` counter, not the PDF's text (no PDF reader installed).

### T147: Every refusable server-action form keeps what was typed
Branch `fix/t147-refused-forms-keep-values` (from T145's), 2026-12-29.
- **Cause.** React resets a `<form>` whose `action` is a function once that action has run, refused or not (react-dom `startHostTransition` → `requestFormReset`). T144 fixed `/treasury`'s `TreasuryForm` alone; T145 found the same on `/assets`, and every `useActionState` form sent through `action={…}` had it.
- **Mechanism.** `useFormAction(send, initial)` in `src/components/online.tsx` (the online forms' shared file): `<form {...form}>` keeps `action` (before hydration it stops the browser sending the form itself) and adds an `onSubmit` that sends the form's data, with its submit button, inside `startTransition`; React then resets nothing. A saved answer (`ok`) resets the form itself, as React did, so success paths are unchanged: the forms on a page show the saved values again (`/closing` keeps « 15000,00 » after « 15 000 »), the invite form and the budget's name empty for the next one, the sheets have closed. `NameForm` maps its `saved` to `ok` for it. `TreasuryForm` uses it too: the comment explaining why is on the hook only.
- [x] Inventory (`useActionState`, `<form action=`, `formAction`: none). Fixed, refusable with typed fields: `TreasuryForm` (`/treasury` sheets), `AssetActionForm` (`/assets` change, debt payment, disposal sheets), `LoanActionForm` (`/loans` installment day, subsidy receipt day), `ValuesForm` and `HensForm` (`/closing`), `CountForm` (`/closing/count`), `ScheduleForm` (`/results`), `AccountingForm` and `LegalIdsForm` (`/settings/accounting`), `InviteForm` (`/settings/members`), `ReplaceForm` (`/settings/posting` sheet), `StatementForm` (`/treasury/bank` sheet), `BudgetPlanner` (`/budget`: its name and placement day; the figures are React state), `NameForm` and `JoinCodeForm` (`/organizations`, onboarding). Not affected: `ReverseEntryForm`, `PeriodLockForm`, `CloseForm`, `YearForm`, `OpenYearForm`, the member row's remove/reset forms, `CancelInvitationButton`, `ImportedTable`, `MatchTable`, `OpenFarmForm` (hidden fields and buttons only); the member row's role (a controlled select); `PasswordForm` (empties after every answer on purpose: no password stays in the page); every `onSubmit` form (never a form action).
- [x] Hidden ids: `/assets`' and `/treasury`'s payment ids are rendered by the server; a refused payment posts nothing, so the same id sent again is a first payment, and a saved one refreshes the page, so the sheet opens next with a new id (the server would take a known one as a retry and post nothing). The budget's id is the form's own, renewed once saved. Asserted: `assets` pays twice after the refusal.
- [x] Tests, T144 style (refusal, values still there, only the wrong field changed, saved): `assets` (the T145 `test.fixme`, now a test, with a second payment), `subsidies` (a receipt day in a locked month), `stocks-at-close` (a provision without its reason), `eggs-at-close` (a laying life in letters), `count` (a count in letters), `report` (the same on `/results`), `accounting-settings` (the simplified method with the CGNC; the identity numbers and a replaced account sent after a demotion, « Action refusée. »), `header` (a name that isn't letters), `members` (the owner's own number; empty once invited), `budget-plan` (sent after a demotion; the name empty once saved), `switch-farm` (a mistyped invite code), `bank` (a balance that isn't an amount). Seen failing on a build without the fix.

### T146: Tests that fail only because the calendar moves on
Branch `test/t146-date-proof-tests`, 2026-12-29/30. Found by running the suites with the JS clock moved forward (an uncommitted `--import` preload, through `NODE_OPTIONS`, that replaces `Date` in every vitest worker by one shifted by N days that keeps ticking; the Prisma CLI of the int global setup is left unshifted, it can't reach the database otherwise). `unit`: 116 files, 907 tests green at +3, +40, +120 and +400 days. `int`: the whole project at +3 days (2027-01-01); the whole run at +400 days could not complete (the test database's connection dropped twice): left to run again.
- [x] `flock/weighings.int.test.ts` "refuses impossible samples…": a weighing on `"2026-12-30"` expected `DAY_IN_FUTURE`; the server takes up to tomorrow, so it failed from 2026-12-29. Now two days after today's farm day.
- [x] `sales/receivables.int.test.ts` "a buyer pays later…": a payment on `"2026-12-31"` expected `DAY_IN_FUTURE`, accepted from 2026-12-30. Now two days after today.
- [x] `ops/demo/demo.int.test.ts` "exports the history's rows…": expected a `FiscalYearClose` row in the export, but the history closes the past year on 16 March, so from 1 January to 16 March there is none (from 2027-01-01, every year). Now expected only once the past year is closed, the condition the test before it already uses.
- Not a defect, an effect of the shift: `ops/retention.int.test.ts` "runs once a day…" fails at any shift: the once-a-day guard is a `RateLimitHit` stamped by the database's `now()`, which the purge, on the shifted JS clock, deletes as expired, so the second call runs.
- No product defect found at those dates. e2e specs read for literal days compared with the real clock: none to change outside the specs other tasks were changing.

### T148: The current tab in view on a phone; a transfer to the same account says why
Branch `fix/t148-tabs-in-view-transfer-refusal`, 2026-12-29. Found in a hands-on pass at 375 px on the built app.
- [x] A scrolling tab strip loaded at its start, the current tab out of sight: « Tableau de financement » (5th of 6 on `/closing/statements?model=normal&tab=tf`) at 528–717 px in a strip 16–359 px in French, at −278 to −167 px in Arabic; the closing's « 3 États de synthèse » cut at 308–470 px in French. Cause: nothing scrolled the strip (`src/components/tabs.tsx`, `overflow-x-auto` only); a browser shows a scroll box at its start. Fix, once in the shared `Tabs` (now a client component for it): an effect on `current` scrolls the strip, and only the strip, by the current tab's overflow in screen coordinates (same in RTL), at once, so nothing animates and the page does not move (`scrollIntoView` would scroll the page too; CSS `scroll-initial-target` is Chromium only). Links, `aria-current`, focus and the no-JS behaviour unchanged; `/fr/batches` first load 196.4 KB (`Tabs` ships there only in the dynamic batch panels). Every screen that uses it gets it: `/closing`, `/closing/count`, `/closing/statements` (steps and parts), `/books`, `/loans`, `/climate`, `/climate/targets`, `/results`, `/budget`, `/threshold`, `/settings/accounting`, `/settings/chart`, `/settings/posting`, `/treasury`, `/treasury/bank`, `/disposal`, `/inbox`, `/prices`, `/staff`, `/stock`, a batch's panels on `/batches`, `/ui-kit`. Guard: `e2e/statements.spec.ts` "the current part and step stay in view in their scrolling strips, in French and Arabic" (375 px; the tab inside the strip and the viewport, the page at `scrollY` 0), seen failing without the fix with the numbers above.
- [x] « Virement entre comptes » (`/treasury`) with one account in « Depuis » and « Vers » said « Vérifiez les champs du formulaire. ». Cause: `recordTransfer` (`src/modules/finance/application/treasury.ts`) refused it as `INVALID_INPUT`, the code for a malformed form. Fix: its own code, `TRANSFER_SAME_ACCOUNT`, « Choisissez deux comptes différents : un virement va d’un compte vers un autre. » in French and Arabic (`errors`, which `/treasury`'s and `/sync`'s message lists already pick); the server's check is the same, both selects still list every account. Guards: `e2e/treasury.spec.ts` "the owner records a transfer between two accounts…" (the refusal's text, both choices and the amount kept, only « Vers » changed, saved; it failed without the fix on the old text) and `src/modules/finance/treasury.int.test.ts` "records a transfer from /treasury's form…".

### T149: A tab strip swiped before the page hydrates stays where it was
Branch `fix/t149-tab-strip-hydration-race`, 2026-12-30. Found by `e2e/books.spec.ts` "a full-books entity sees its draft income statement and balance sheet", failing at line 84 after T148.
- [x] The tap on « Produits et charges » (5th of 6 on `/fr/books`, past the strip's edge at 412 px) did not open it. Measured on the built app: the strip, streamed in its Suspense boundary, was not hydrated when the test clicked; Playwright scrolled it to `scrollLeft` 340 and sent pointerdown on the link; that event made React hydrate the boundary at once, so T148's effect ran inside the tap and scrolled the strip back to the current tab (340 → 0); the mouseup then hit another place, and the click went to the `<nav>`, not the link. A person who swipes the strip and taps before the JS has run gets the same. Cause: T148's effect moved a strip somebody had already scrolled. Rule, in `src/components/tabs.tsx`: the effect's first run (hydration) leaves a strip that is no longer at its start alone (a fresh strip is at 0, in RTL too, and still shows its current tab as T148 does); later runs (a client navigation, which keeps the strip) still scroll by the current tab's overflow only, so a tab tapped in view does not move. Guard: `e2e/statements.spec.ts` "a strip swiped before the page hydrates stays where it was, in French and Arabic" (the page's JS held back, the parts strip swiped to its end, then released: `scrollLeft` must not change once hydrated), failing 5 of 5 without the fix (596 expected, 0 received); T148's strip test and `e2e/books.spec.ts:62` pass with it. No other effect under `src/` scrolls on mount: `pager-scroll.tsx` scrolls only after a pager link was clicked, `register-document.tsx` only on a contents link's click.

### T150: CI checks the dependencies for known advisories
Branch `ci/t150-dependency-audit`, 2026-12-30.
- [x] `audit` job in `.github/workflows/ci.yml`: `pnpm audit`, all severities, production and development, from the lockfile alone (no install). Its own job, so a new advisory does not hide the code checks. `docs/dependencies.md` says so in place of "run it by hand". On this tree: no known vulnerabilities. The workflow itself has not run: GitHub Actions is off for the repository.

### ✅ Checkpoint M1
- [ ] SPEC §9 success criteria 1–5 are met.
- [ ] Retrospective, then plan M2.
