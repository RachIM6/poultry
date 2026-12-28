# Spec: poultry farm management platform (Morocco)

_v0.1, 27 Oct 2026. Status: **approved** (27 Oct 2026). Module ids and milestones come from the approved [CAPABILITY-MAP.md](CAPABILITY-MAP.md). The domain background is in [NEEDS-ANALYSIS.md](NEEDS-ANALYSIS.md) and [SCOPE.md](SCOPE.md). Decisions are recorded in [docs/decisions/](docs/decisions/)._

## 1. Objective

An **offline-first, installable web app (PWA)** in **Arabic and French**. It lets Moroccan poultry farms run the whole production cycle:
- placement → daily follow-up → health → sale → money → compliance;
- for every production type (broiler, turkey, layers + pullets, beldi / free-range, ducks / quail / other).

**Primary users**
- **Farm owner:** decisions, money, compliance.
- **Manager:** runs the farm day to day.
- **Worker:** enters daily data on a phone, often a low-end Android, with a weak network.

Vets and accountants come in M5.

**What success looks like**
- A pilot farm runs a **complete broiler batch** in the app, from placement to the last sale, **without internet on the farm**.
- At the end, it knows its **mortality, FCR and EPEF** and its **cost per kg**.
- It has the data needed for the **ONSSA health register** (the PDF itself comes in M2).

**Out of scope for v1:** Darija and voice entry, native apps, hatchery, feed formulation, cooperative and integrator modules, marketplace, AI assistant, IoT. See the capability map, "Later".

## 2. Tech stack

| Layer | Choice | ADR |
|---|---|---|
| Client | **PWA**: Next.js App Router pages, service worker (Serwist), IndexedDB (Dexie) | [ADR-001](docs/decisions/ADR-001-pwa-only-client.md), [ADR-003](docs/decisions/ADR-003-offline-first-sync.md), [ADR-014](docs/decisions/ADR-014-compacted-pull.md) |
| Server | **Single Next.js app** (route handlers + server actions), TypeScript strict. Modular monolith, scaled out as copies of the same app | [ADR-002](docs/decisions/ADR-002-nextjs-modular-monolith-postgres.md), [ADR-012](docs/decisions/ADR-012-no-separate-backend.md) |
| Database | **PostgreSQL 16+** through **Prisma** | ADR-002 |
| Validation | **Zod**. The same schemas run on the client (offline writes) and the server (sync push) | ADR-003 |
| i18n | **next-intl**. Locales `ar` (default, RTL) and `fr`. Tailwind logical properties | [ADR-004](docs/decisions/ADR-004-i18n-arabic-french-rtl.md) |
| Auth | Phone number (+212) or email + password, invitations by one-time invite code; SMS one-time code (OTP) off behind `AUTH_SMS_ENABLED`. Database sessions in httpOnly cookies | [ADR-005](docs/decisions/ADR-005-phone-otp-auth.md), [ADR-015](docs/decisions/ADR-015-password-login.md) |
| Tenancy | One shared database. Every farm-data row carries `organizationId`, enforced in one data-access helper | [ADR-006](docs/decisions/ADR-006-multi-tenancy-and-audit.md) |
| Styling | Tailwind CSS | — |
| Tests | Vitest (unit + integration on a real Postgres), Playwright (e2e incl. offline) | — |
| Tooling | Node 24 LTS, pnpm, Docker Compose (local Postgres), GitHub Actions | — |
| Hosting | **Open**: depends on law 09-08 (data location) | [ADR-007](docs/decisions/ADR-007-data-protection-and-hosting.md) |

Exact package versions are pinned in `package.json` when the project is scaffolded (task T1). From then on, the lockfile is the source of truth.

## 3. Commands

```bash
docker compose up -d db        # local PostgreSQL
pnpm install
pnpm db:migrate                # prisma migrate dev
pnpm db:seed                   # reference data + demo farm
pnpm dev                       # http://localhost:3000
pnpm lint                      # eslint (incl. module-boundary rule)
pnpm typecheck                 # tsc --noEmit
pnpm test                      # vitest: unit + integration
pnpm test -- src/modules/flock # one module
pnpm test:e2e                  # playwright (starts the app; includes offline scenarios)
pnpm build                     # production build
```

## 4. Project structure

```
src/
  app/[locale]/...        pages (UI routes), one folder per area
  app/api/sync/...        sync push / pull endpoints
  app/api/auth/...        sign-up / sign-in with a password (I1, ADR-015) / logout / password reset; OTP request / verify off (AUTH_SMS_ENABLED)
  modules/<module-id>/    one folder per capability-map module (layout: ADR-008, skill poultry-ddd)
    index.ts              server API: with schema.ts and shared.ts, the only files other modules may import (ADR-008, ADR-009)
    schema.ts             Zod schemas + mutation types (shared client/server)
    shared.ts             the same without Zod: mutation names, DTO types, domain functions, for the phone's screens (ADR-009)
    domain/               strict modules: pure, isomorphic rules (KPIs, withdrawal, aggregates)
    application/          strict modules: use cases (transaction + audit)
    infrastructure/       strict modules: Prisma repositories + mappers
    service.ts            light modules: Prisma + rules in one place
    *.test.ts             tests next to the code
  lib/                    db client, tenant context, auth session, i18n, formatting, security
  lib/kernel/             Result, Clock, FarmDay, branded ids (the only lib code domain/ may import)
  offline/                Dexie database, outbox, sync engine, service worker
prisma/                   schema.prisma, migrations/, seed.ts
messages/                 ar.json, fr.json (every user-facing string)
e2e/                      Playwright tests
docs/decisions/           ADRs
tasks/                    plan.md, todo.md
```

**Module boundary rule:** code in `src/modules/a/` can import `src/modules/b/index.ts` only if the capability map says `a` depends on `b`. The rule is enforced with ESLint's built-in `no-restricted-imports`, configured once per module.

ESLint also enforces two more rules (ADR-008), both tested in `eslint.boundaries.test.ts`:
- **`domain/` is pure:** no Next, React, Prisma or Node imports;
- **no system clock** in `domain/` or `application/`: use the `Clock`.

**Project skills:** `.claude/skills/poultry-ddd` (architecture) and `.claude/skills/poultry-auth` (login, sessions, rate limits). Contribution rules: `CONTRIBUTING.md`.

## 5. Code style & domain conventions

```ts
// src/modules/flock/kpi.ts: pure, unit-tested, integers in, numbers out
export type BatchTotals = {
  placed: number;          // birds
  dead: number;            // cumulative, incl. culls
  feedGrams: number;       // cumulative
  liveWeightGrams: number; // sold + estimated on hand
  ageDays: number;
  avgWeightGrams: number;
};

/** FCR = feed consumed / live weight produced. Null until something has been weighed. */
export function feedConversionRatio(t: BatchTotals): number | null {
  return t.liveWeightGrams > 0 ? t.feedGrams / t.liveWeightGrams : null;
}

/** EPEF (European Production Efficiency Factor) = livability% × avg weight kg / (age × FCR) × 100 */
export function epef(t: BatchTotals): number | null {
  const fcr = feedConversionRatio(t);
  if (fcr === null || t.ageDays === 0) return null;
  const livability = ((t.placed - t.dead) / t.placed) * 100;
  return (livability * (t.avgWeightGrams / 1000)) / (t.ageDays * fcr) * 100;
}
```

| Convention | Rule |
|---|---|
| Naming | `camelCase` for code, `PascalCase` for types and Prisma models, `kebab-case` for files and module ids. English in code. Arabic and French only in `messages/` |
| IDs | **UUIDv7, generated on the client**, so records created offline keep their id |
| Money | **Integer centimes** (`bigint` in the database). Never floats. Shown as `1 234,50 DH` |
| Weights / feed | **Integer grams.** Water in **integer millilitres** |
| Time | Timestamps in UTC. **Farm days** (daily entries, ages) are `date` values in the `Africa/Casablanca` zone. Morocco changes its UTC offset around Ramadan, so never derive a farm day from a UTC offset by hand |
| Digits | Western digits (0–9) in **both** locales, as used in Morocco |
| Validation | Zod at every trust boundary (forms, sync push, route handlers). Server-side validation is authoritative |
| Errors | Domain errors return a typed `{ code, messageKey }`. The UI translates `messageKey`. No raw error strings reach users |
| Comments | Explain *why* (rule, legal article, formula source). Nothing else |

## 6. Testing strategy

| Level | Tool | What | Where |
|---|---|---|---|
| Unit | Vitest | Pure domain logic: KPIs, withdrawal dates, vaccine plan generation, stock valuation, weighing stats, sync merge rules. **Every branch covered** | `src/modules/**/*.test.ts` |
| Integration | Vitest + real Postgres (separate test database, reset per file) | Services and route handlers: **tenant isolation**, permissions, **sync idempotency**, migrations | `src/**/*.int.test.ts` |
| E2E | Playwright, mobile viewport, `ar` and `fr` | Main journeys, including **going offline** (`context.setOffline(true)`), reloading, and syncing back | `e2e/` |
| Manual | Real low-end Android phone + an iPhone with the app installed | Install, offline for a whole day, sync | Checkpoints in `tasks/todo.md` |

No global coverage percentage. The bar is: every domain rule in this spec has a test, and every bug fix adds one.

## 7. Boundaries

- **Always**
  - Run `pnpm lint && pnpm typecheck && pnpm test` before every commit.
  - Read and write farm data only through the tenant context.
  - Put every UI string in **both** `ar.json` and `fr.json`.
  - Use integer money, weights and volumes.
  - Generate ids on the client.
  - Write audit events for edits and deletions of farm data.
- **Ask first**
  - Adding a dependency.
  - A migration that drops or renames columns.
  - Changing the sync protocol. (2026-11-23: optional `messageValues` added to rejected results, decided by the product owner; backward compatible, old phones ignore it. 2026-11-24: compacted pull, snapshot from 0 and read-back of refused records, [ADR-014](docs/decisions/ADR-014-compacted-pull.md), decided under the owner's standing instruction; additive, old phones keep working.)
  - Adding an external service (SMS / WhatsApp provider, hosting, analytics).
  - Changing a module's dependencies in the capability map.
- **Never**
  - Commit secrets or `.env`.
  - Log OTP codes or full phone numbers in production.
  - Query across organisations outside the admin tooling.
  - Delete or skip a failing test to get to green.
  - Add Darija strings in v1.
  - Store farm data with a provider or in a location not approved in ADR-007.

## 8. M1 functional requirements (milestone "Broiler core")

These are the testable requirements per module id for M1. They become `SPEC-<id>.md` when a module grows beyond M1.

### `identity`
- I1. Sign up / log in with a Moroccan mobile number or an email (at least one) and a **password** of 10 to 128 characters ([ADR-015](docs/decisions/ADR-015-password-login.md), 2026-11-24, supersedes ADR-005's login).
  - **Deferred, off behind `AUTH_SMS_ENABLED` (default false) until an SMS provider is chosen (OQ2):** log in with a Moroccan mobile number and a **6-digit one-time code**:
    - the code expires after **5 min**;
    - **5 wrong attempts** lock the code;
    - **3 code requests per 15 min** per number.
- I2. A session lasts **30 days** on the device and keeps working offline. It is refreshed when the app comes back online.
- I3. Language AR / FR is chosen at first launch and can be changed anytime. The choice is saved on the user.
- I4. The owner invites members with a role: `owner`, `manager` or `worker`. An invitation is accepted only with its **one-time invite code** (8 characters, 7 days, single use), shown once to the owner, who hands it over; the phone number on it is only a label (ADR-015).
- I5. A `worker` can create daily entries, weighings and vaccination records, and can view batches. **A worker cannot see prices, costs, sales amounts or supplier credit.** A `manager` can do everything except organisation settings and member management.

### `farm-registry`
- F1. First login → create the organisation and its **legal entity**:
  - form: individual / indivision / company / cooperative / association / GIE;
  - the accounting profile is derived from the form and used in M2 (its shape changes in M2: [ADR-010](docs/decisions/ADR-010-accounting-model.md), [SPEC-finance.md](SPEC-finance.md) FN1).
- F2. A farm has a name, region and province, commune, optional GPS, and optional **ONSSA authorization number + expiry date**.
- F3. A poultry house has a name, floor area (m²), capacity (birds) and type (open / closed).
- F4. Farms and houses can be created and edited **offline**.

### `reference-data`
- R1. Broiler strains **Ross 308** and **Cobb 500** with **daily standard body weight and cumulative feed** (as-hatched), imported from the breeders' published performance objectives. Each value has its source and version.
- R2. A broiler **vaccination protocol template** (Newcastle, infectious bronchitis, Gumboro…) that the farm can edit. ⚠️ The default template must be **reviewed by a vet** before the pilot.
- R3. Product catalogue: feed phases (starter / grower / finisher), vaccines, and medicines with a **meat withdrawal period in days**.
- R4. Reference data is read-only for farms, cached offline, and versioned.

### `notifications`
- N1. In-app inbox + **web push** (on Android; on iPhone only when the app is installed).
- N2. Quiet hours per user (default 22:00–06:00). Notifications that are not urgent are held until the end of quiet hours.
- N3. Other modules send notifications through one function, `notify(userIds, templateKey, params, urgency)`. Templates exist in AR and FR.
- N4. A WhatsApp channel is added as soon as a provider is chosen (an open question).

### `inventory`
- S1. Stock items per farm: feed (with phase), vaccines and medicines (**lot + expiry**), disinfectants (SPEC-finance FN6, T143), litter, gas, other.
- S2. A purchase records supplier, date, quantity, unit price, and amount paid now. The rest becomes **supplier credit** with an optional due date. Supplier balance = purchases − payments.
- S3. Stock is a **ledger of movements** (purchase, consumption, adjustment). Quantities are never edited in place. Stock on hand = sum of movements.
- S4. Recording feed consumption (flock) or vaccine / medicine use (health) **creates the consumption movement automatically**.
- S5. Valuation uses the **weighted average cost** per item and farm, so each batch gets its share of input costs.
- S6. An alert fires when stock goes below a threshold set per item.

### `flock`
- B1. Create a batch: house, species broiler, strain, placement date, chicks placed, hatchery, delivery note n°, chick unit price, average day-old weight (optional), dead on arrival. **One open batch per house.**
  - **Correcting a placement** (owner, manager: `flock.manage`; offline, `flock.correctPlacement`): while the batch is open, a typing error is fixed in the chicks placed, the free chicks, the dead on arrival, the chick price and the delivery's VAT, the strain, the placement day, the hatchery and the delivery note, and in the house (one of the batch's farm that would take it) only before any daily entry, weighing or sale. The corrected placement is checked as a new one; its day stays on or before the batch's first day of data and on or after the day the house's previous batch closed; the birds started stay at least the birds already dead, culled or sold. Not a batch made by a transfer to lay (SPEC-m3 B13: its figures come from the pullets). Audited with the fields before and after. Birds on hand, mortality, the KPIs and the register follow, as they are computed from the batch; finance reposts the chicks (SPEC-finance FN7) and the placement debt follows (SPEC-finance §9 "Placement debts"). A corrected placement day moves the vaccination plan in the same write: each line not yet done keeps its day of age (one moved by hand too, SPEC-m5 PA4), so its due day moves by the same days; a vaccination given keeps the day it was given. A moved line's reminders (H2) go out for its new day, not again for the old one; the phone shows the new days at once. The placement day also stays on or before the first day health recorded on the batch (a vaccination given, a treatment started, a vet visit): a later day is refused and nothing of the correction is kept; the phone refuses it at once against the vaccinations given, treatments and vet visits that it holds, as the server does (as built, 2026-11-25).
- B2. **Daily entry, one per batch per farm day:**
  - mortality count + cause (from a list) and culls;
  - feed consumed (item + kg);
  - water (L, optional);
  - note.
  - It can be done **in under 60 seconds** on a phone.
  - It can be edited until the batch is closed. Each edit is audited.
- B3. Weighing: sample birds, entered as individual weights or as a total ÷ count → average weight, and **CV% (uniformity)** when individual weights are entered. Compared with the strain standard for that age.
- B4. Live KPIs: age (days), birds on hand, mortality %, feed per bird, average weight vs standard, **FCR**, **EPEF**, average daily gain. Formulas are in `kpi.ts` and covered by unit tests.
- B5. A sale of part of the birds (thinning, in `sales`) lowers the number of birds on hand while the batch stays open.
- B6. Closing a batch:
  - **automatic** when birds on hand reach 0;
  - **manual** with a reason.
  - The final KPIs and the **cost per kg sold** (chicks + consumed inputs + other costs entered) are then locked. Screens show FN13's cost per kg instead, which also counts the batch's expenses (SPEC-finance §9 "One cost per kg").
  - **Reopening**, decided default, to review (2026-11-25): a wrong last sale, a missed mortality or a late cost can be fixed. The owner alone (`finance.manage`: it changes the books' batch results) taps "Rouvrir la bande" on a closed batch, confirms and gives a reason; offline like the closing (`flock.reopenBatch`, idempotent by mutation id). The batch is open again, its closing's figures cleared (kept in the audit with the reason), its house occupied again, and the phones get it at the next pull. Refused `HOUSE_HAS_NEWER_BATCH` once its house took a batch placed on or after its closing day (open or closed), `HOUSE_HAS_OPEN_BATCH` when the house would not take it as a placement (SPEC-m3 B8, B9), `BATCH_TRANSFERRED` for pullets moved to laying (their hens live on in the layer batch, SPEC-m3 B13), `CLEANOUT_STARTED` once a clean-out of its house (BS4) was started after it or on or after its closing day (the house was emptied and cleaned), `PERIOD_LOCKED` while the month of its closing is locked and `YEAR_CLOSED` once that fiscal year is closed (SPEC-finance FN5, FCX6: those books never change this way); the phone checks the house, the transfer and the clean-outs it holds, the server all of them and the books. No age limit: the period lock and the year close bound it, and a number of days would be a threshold nobody set. Finance releases its frozen shares (FN14, audited), so its result is computed again while it is open (FN13); a closing posts no entry (FN7), so there is nothing to reverse, and each correction that follows (a sale cancelled and typed again, an expense) posts its own reversal and new entry. Closing it again (the last sale, or by hand) locks new figures and freezes its shares anew. Not changed by a reopening: the year-end close run (FCX4) of a year not closed yet shows the batch's change to post again if its closing moves across the year end.

### `health`
- H1. Creating a batch generates its **vaccination plan** from the farm's protocol (due day = age).
- H2. Reminders the day before and on the due day. Marking a vaccine as done records date, product lot (taken from stock), method and who did it.
- H3. A treatment records product, dose, start and end dates, reason and prescriber (name). **Withdrawal end date = end date + the product's withdrawal days.**
- H4. The batch shows a **"withdrawal in progress until …"** banner while a withdrawal period is running.
- H5. Vet visit log: date, vet name, notes.
- H6. All this data is stored in a form that can rebuild the **ONSSA health register** in M2.

### `sales` (live birds)
- V1. Buyers: name, phone, type (trader / abattoir / live-bird market / other).
- V2. A sale records:
  - batch, date, buyer;
  - number of birds;
  - farm weight (kg) and, optionally, buyer weight → **weighing gap**;
  - price per kg → amount;
  - payment method (cash / cheque / bill of exchange / transfer / credit), amount paid, and for cheques or bills the number and due date.
- V3. **A sale is blocked while a withdrawal period is running** on that batch, with an explanation. There is no override in v1. ⚠️ To be validated with a vet.
- V4. Receivables list: unpaid amounts with their due dates. Reminder on cheque and bill due dates.
- V5. A printable **origin document** per sale, in AR or FR (law 49-99 art. 10).

### Cross-cutting (M1)
- X1. **Offline for at least 7 days:**
  - every M1 action works offline and survives a reload;
  - the sync status is always visible (pending count, last sync);
  - **no data is lost or duplicated** when syncing (idempotent);
  - dead link, decided default, to review: on a connected-but-dead link (one bar of 3G), a page or a tap on a link gives up after **5 s** and opens its offline shell or the offline page (`src/sw.ts`). For 10 s after a timed-out tap, page requests get 1 s, so Next's reload after the failed tap doesn't wait 5 s more: a tab reaches its shell in about 7 s (5 s, 1 s, then the shell's load). `/api/*` has no timeout: a sync pull can take longer on 3G. `e2e/dead-link.spec.ts` checks it;
  - start screen, decided default, to review: the installed app opens on `/{locale}/today` (the manifest's `start_url`), the farmer's day, a precached shell that works offline and shows a login link when nobody has signed in on the phone.
- X2. Two devices editing the same farm converge after sync. For the same daily entry, the last write received by the server wins, and the overwritten version stays in the audit log.
- X3. **Tenant isolation:** no API returns or accepts data from another organisation. Integration tests prove it for every endpoint.
- X4. Accessibility basics: touch targets ≥ 44 px, WCAG AA contrast, labels on every input, works at 200% zoom.
  - Zoom, decided default, to review: "works at 200% zoom" means WCAG 1.4.10 reflow, no sideways page scroll at 320 CSS px wide (1280 px at 400 %). 200 % of a 412 px phone (206 px) is not required.
  - `e2e/a11y.spec.ts` checks, on every main screen in `fr` and `ar`: the targets at 412 px and at 320 px (a link inside running text is exempt, WCAG 2.5.8), buttons, links, fields, disclosures and `role="button"` / `"tab"` / `"menuitem"` alike; the accessible names, and a label of its own on each file input; the 320 px reflow; contrast to WCAG 2.2 AA (text 4.5:1, large text 3:1, a field's edge and the focus ring 3:1), computed in the page. It checks again with every `<details>` and every collapsed disclosure button (`aria-expanded="false"`, a destructive one aside) open, so a button that reveals a form carries `aria-expanded`. `e2e/no-overflow.spec.ts` checks the 412 px phone width.

## 9. Success criteria (M1 done)

1. **The pilot works.** One real farm completes a broiler batch (placement → last sale → closed). The worker uses the app daily, the owner reads KPIs and the cost per kg. Most entries happen offline.
2. **The e2e suite passes** in `ar` and `fr` on a mobile viewport. It includes this offline journey: create batch → 3 daily entries → weighing → vaccine done → reload → online → synced → visible on a second device.
3. **Performance budget:**
   - First load of the app shell is **≤ 200 KB of JS** (compressed). Measured in the build output.
   - Daily-entry screen is **interactive in under 3 s** on a mid-range Android with Chrome, with "Fast 4G" throttling. Measured with Lighthouse.
   - Fully offline after the first load.
4. **Security:** the login limits (sign-in and sign-up rate limits, adaptive captcha: I1, ADR-015), session cookie flags (httpOnly, Secure, SameSite=Lax) and tenant-isolation tests all pass. A security review (`security-and-hardening`) has no open high findings.
5. **i18n:** 0 missing keys in `ar` or `fr` (checked in CI). No layout breaks in RTL on the M1 screens (visual check at the checkpoint).

## 10. Open questions

| # | Question | Blocks |
|---|---|---|
| OQ1 | **Hosting location** and law 09-08: host in Morocco, or abroad with a CNDP authorization for the transfer? | Staging / pilot deploy (T25) |
| OQ2 | SMS / WhatsApp provider for OTP and notifications. Cost per message | T5 (production OTP), N4 |
| OQ3 | Minimum supported phones (Android version, RAM, iPhone share): answered by interview question Q3 | Performance budget, T4 |
| OQ4 | Vet review of the default vaccination protocol and of the withdrawal-period block. **Official minimum decided** (2026-11-24, below); the vet review stays open | T10, T19, T20 |
| OQ5 | Source and licence of the strain standard curves (Aviagen / Cobb performance objectives). **Decided** (2026-11-24, below): no values | T10 |
| OQ6 | Pricing / who pays (farm, integrator, feed supplier) | Not M1 |

Decided defaults from the official texts (2026-11-24, sources in [docs/sources/onssa/README.md](docs/sources/onssa/README.md)):

- **OQ4, Newcastle required.** Arrêté n° 3308-17 du 10 décembre 2017 (BO n° 6700 du 6 août 2018, p. 1557), art. 13: Newcastle vaccination “est obligatoire pour les volailles et les oiseaux captifs” (art. 2: “volaille” is any bird kept for meat or eggs, so every production type), “dans le cadre des programmes de vaccination validés par le directeur général de l’ONSSA”. Art. 14: ONSSA-authorised vaccines only, given by a vet holding the mandat sanitaire; the register records the type, commercial name, lot, date, number, species and age. ONSSA publishes no programme (no ages, no strains): programmes are farm-specific. The app keeps `REQUIRED_VACCINES` (Newcastle, catalogue product `vaccine-newcastle`, all production types) in `src/modules/health/domain/required.ts` and shows a **warning, never a block**, on the protocol editor and on an open batch’s vaccination plan when no Newcastle line exists, citing art. 13 and the ONSSA-validated programme (chicks may have been vaccinated at the hatchery). The protocol templates stay empty and `reviewedByVet: false`.
- **OQ4, vaccination programme stays per farm** (decided 2026-11-24, to review). Arrêté n° 3308-17, art. 13: Newcastle vaccination is done « dans le cadre des programmes de vaccination validés par le directeur général de l’ONSSA »; loi n° 49-99, art. 7: the owner designates the private vet who carries out the prophylaxis. No official text gives an age, a strain or a route, so the app ships **no default schedule**: the farm types its vet’s programme. The catalogue adds the vaccine types `vaccine-marek` and `vaccine-avian-influenza-h9n2` (authorised vaccines exist on the ONSSA positive list of 6 May 2025; withdrawal `null`). The batch screen shows the notifiable diseases of dahir n° 1-75-292, art. 1, and the duty to declare a suspected case (art. 3; arrêtés n° 3308-17, 2466-17 and 2836-17, art. 1): SPEC-m2-compliance CQ8, CQ9.
- **OQ4, withdrawal periods.** No official withdrawal list exists: the ONSSA “Liste positive des médicaments vétérinaires” (6 May 2025) has no withdrawal column. Withdrawal days stay typed on each treatment; the form says where they come from: the notice (AMM) or the vet’s prescription (loi n° 49-99, art. 9).
- **OQ5, growth curves: no values, licence status recorded.** Every breeder table checked (Aviagen Ross 308 and Arbor Acres, Hubbard, Cobb 500, Hy-Line, Lohmann; Aviagen Turkeys not verified) is copyrighted with no reuse licence: none is usable without the breeder’s written permission, and nothing is committed. Details, URLs and quotes in `prisma/seed/reference/curves/README.md` (Licence status).
