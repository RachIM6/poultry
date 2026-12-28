# Implementation plan: M4 farm operations

_v0.1, 17 Nov 2026. Status: **draft**. Implements [SPEC-m4.md](../SPEC-m4.md) (`workforce`, `climate`). Task numbers T70–T89 (T40–T49 are M2 compliance, T50–T69 M3)._

Definition of done, file layout and verification commands are the same as [todo.md](todo.md). Both modules start **light** (poultry-ddd §1): a `service.ts`/`sync.ts` with Prisma and the rules, and pure, isomorphic rules in `domain/` because the phone runs them too (task list, verdicts, pay). Each task: domain test → integration test (tenant isolation, idempotency, worker stripping) → screen → Playwright spec, then lint, typecheck, `pnpm test`, the spec.

Branches `feat/t<N>-<slug>`, each stacked on the previous one; the first on `docs/m4-plan`, itself on `feat/u12-desktop-home` (#78). Databases `poultry_m4` / `poultry_test_m4`, Playwright on `E2E_PORT=3500`.

Screens are static shells under `src/app/[locale]/(app)/`, precached in `src/app/serwist/[path]/route.ts`, reading IndexedDB. Nothing new in the app shell or on `/batches` (`e2e/budget.spec.ts`, a few hundred bytes of margin): new screens are their own routes, linked from "Plus".

## Dependency graph

```
T70 employees ── T71 day tasks (pure) ── T72 routines + one-off ── T73 "Mes tâches" ── T74 assignment
T70 ── T75 attendance ── T76 advances ── T77 labour rules + pay ── (T78 CNSS export, blocked MQ3)
T70 ── T86 trainings and accidents
T80 climate targets ── T81 readings ── T82 alerts
                       T81 ── T83 power cuts ── T84 history
```

The climate chain does not depend on workforce; it is stacked after it only to keep one chain of PRs.

## Tasks

### T70: Employees (WF1–WF3)
**Description:** `Employee` table (workforce), mutations `workforce.saveEmployee` (create or edit, field-level last write wins) and `workforce.markLeft`; synced entity `employee`, wage and CNSS number stripped for workers. `/staff` static shell: list per farm, add / edit form, link to a member.
**AC:**
- [x] A worker pulls employees without `dailyWageCentimes` and `cnssNumber`; a worker's `saveEmployee` is refused (integration test). (`workforce/employees.int.test.ts`; the phone is stripped too.)
- [x] Linking one member to two employees of a farm is refused (`MEMBER_ALREADY_LINKED`).
- [x] An employee added offline on `/staff` survives a reload and syncs once (Playwright). (`e2e/staff.spec.ts`)

Done 2026-11-17 (branch `feat/t70-employees`), decisions taken without asking:
- **Two mutations,** `workforce.createEmployee` and `workforce.updateEmployee` (only the changed fields, like farms); leaving is `leftOn`, no separate mutation.
- **The member link is the phone number:** the server sets `userId` to the member who signs in with the employee's phone, when the employee is saved (`identity.memberByPhone`). A worker invited after their employee record is linked by saving the employee again. No members list on the phone was needed.
- **Workers** pull every employee's name, job and houses (to see who does what), never the phone, wage or CNSS number.
- **Jobs** are a short list: team lead, poultry worker, guard, other.
- `components/scoped.tsx`: the "who is signed in on this phone" gate shared by M4's static shells.
**Size:** M

### T71: Day tasks (WF4, WF7 rule)
**Description:** `workforce/domain/tasks.ts`: `dayTasks(day, records)` → tasks with key, kind, house, time, reason, assignees, done. Pure; reads the flock and health DTOs the phone already has.
**AC:**
- [x] Unit tests: entry task per open batch, done once the entry exists; vaccine due and late, done once recorded; routine every *n* days from its start, not after it stops; one-off on its day; cancelled one-off gone; assignee rule (explicit → house → farm); an employee who left gets nothing. (`workforce/domain/tasks.test.ts`)

Done 2026-11-17 (branch `feat/t71-day-tasks`), decisions taken without asking:
- **`dayTasks(farmId, day, inputs)`** takes plain records (structural types), so it needs no flock or health import and the same records the phone already holds feed it.
- **Two kinds of routine:** every *n* days from a calendar day, or from an age of the house's open batch (e.g. a weighing every 7 days from day 7). A batch routine without an open batch in its house generates nothing.
- **Vaccines:** due that day or late (not yet done), and those done that day (shown done). The day before is the home's job (`Today`), not a task.
- **Order:** untimed tasks first (entry, vaccines), then by time.
- **Assignment** (WF7, the rule only): a reassignment that day (the last one), else the routine's or one-off's own assignee, else the active employees who look after the house, else every active employee of the farm. An assignee who left or hasn't started falls through to the next rule.
**Size:** M

### T72: Routines and one-off tasks (WF5)
**Description:** `Routine` and `OneOffTask` tables and mutations (`workforce.saveRoutine`, `stopRoutine`, `addTask`, `cancelTask`), manager part of `/tasks`.
**AC:**
- [x] Idempotent, tenant-isolated, worker refused (integration). (`workforce/tasks.int.test.ts`)
- [x] A routine created offline shows in today's list after a reload (Playwright). (`e2e/tasks.spec.ts`, with a one-off task)

Done 2026-11-17 (branch `feat/t72-routines`), decisions taken without asking:
- **`saveRoutine` creates or replaces the whole routine;** stopping is saving it with `stopOn` = today (no `stopRoutine` mutation). Two managers editing one routine offline is rare enough for last-write-wins on the whole record.
- **A one-off task is never deleted,** only cancelled (`cancelTask`), so a phone that saw it learns it was cancelled.
- **Every member pulls routines and one-off tasks** (no money in them): a worker's phone needs the farm's whole list to compute its own.
- **`/tasks`** is a static shell linked from "Plus" for everyone: today's list (each entry or vaccine task opens its batch), and for owners and managers the assignee of each task, "Ajouter une tâche" and the routines with "Arrêter". The ticks and the worker's own view come with T73.
- A batch-age routine has no default start age in the form: the manager types it.
**Size:** M

### T73: "Mes tâches" (WF6, WF8)
**Description:** `TaskDone` (task key + farm day, who, when; deleting it is the untick). `/tasks` static shell (`W-Tasks`): greeting, done count and bar, the list; ticking offline.
**AC:**
- [x] Ticking twice the same task and day stores one completion; unticking on another day is refused (`TASK_DAY_PAST`). (`workforce/task-done.int.test.ts`)
- [x] Offline: the linked worker ticks a routine, reloads, it is still done; online it syncs (Playwright). (`e2e/my-tasks.spec.ts`: a real invited worker, who doesn't see another employee's routine)

Done 2026-11-17 (branch `feat/t73-my-tasks`), decisions taken without asking:
- **The completion's id is a UUIDv5 of task key + day,** like a daily entry's: two phones ticking the same task converge on one record, and a second tick is "applied" with no change.
- **Only routines and one-off tasks are ticked** (`tickable`); an entry or vaccine row opens its batch, where recording it is what makes it done.
- **No ticking ahead or made up:** a future day is refused (`DAY_IN_FUTURE`), a day more than 7 days back too (`TASK_DAY_PAST`: SPEC X1's offline week), and the task must fall on that day (a one-off of that day, not cancelled; a routine whose rule falls then, a batch routine through `flock.batchPlacedInHouseOn`). An untick is allowed the same farm day only, so past days stay the record. The server's farm day decides. (Raised by the automated security review.)
- **Any member may tick any task of the farm** (`workforce.record`, all roles); the worker's screen only shows them theirs. A worker takes back only their own tick; owners and managers any.
- **The worker's view:** a member linked to an active employee of the farm sees "Bonjour …", the dark "x faites sur y" card with one bar per task, and only the tasks assigned to them. A worker not (yet) in the staff sees the whole farm's list with a note saying the manager can add them. Owners and managers always see every task with its assignee.
- The mockup's "Arrivé à 06:30" chip comes with check-in (T75).
**Size:** M

### T74: Assignment (WF7)
**Description:** `TaskAssignment` (task key + day → employee), `workforce.assignTask`; the manager's list shows the assignee and a "Confier à" select.
**AC:**
- [x] A reassigned task leaves the first worker's list and appears in the other's (unit + Playwright). (Unit: `workforce/domain/tasks.test.ts` since T71; `workforce/assignment.int.test.ts`; `e2e/assignment.spec.ts`: given offline, "Pour : Hamid M.", synced once.)

Done 2026-11-17 (branch `feat/t74-assignment`), decisions taken without asking:
- **One record per task and day,** id = UUIDv5 of organisation + key + day, upserted: the last assignment received wins (no history beyond the audit log). The organisation is in the id (checked on apply) so another organisation can never take this one's id first (automated security review).
- **Any task can be given,** entries and vaccines too (`entry|vaccine|routine|oneoff:<uuid>`), but only to an employee of that farm who works there that day (`EMPLOYEE_NOT_ACTIVE`).
- **Screen:** under each of today's tasks, owners and managers get a "Confier à…" select of the farm's active employees. Today only: planning other days' assignments waits for a need.
**Size:** S

### T75: Attendance (WF9)
**Description:** `Attendance` (employee, day, status, arrival time), `workforce.checkIn` (own linked employee, today) and `workforce.setAttendance` (manager). "Je suis arrivé" on `/tasks`; month grid on `/staff`.
**AC:**
- [x] A worker's `checkIn` for another employee is refused; checking in twice keeps the first time (integration). (`workforce/attendance.int.test.ts`)
- [x] Check-in offline then the manager sees "P" in the grid after sync (Playwright). (`e2e/attendance.spec.ts`)

Done 2026-11-17 (branch `feat/t75-attendance`), decisions taken without asking:
- **One record per employee and day,** id = UUIDv5 of employee + day: the worker's check-in and the manager's edit meet on one record. The employee is checked to be the caller's organisation's first, so no one else can take the id.
- **Check-in** (`workforce.record`): only for the employee linked to the caller, for the farm day the phone recorded it (its clock, in the audit log), within the employee's working period, up to SPEC X1's offline week back, never ahead (automated security review). A second check-in, or one after the manager already set the day, changes nothing.
- **The arrival time is the phone's farm clock** (HH:MM); the server keeps it as sent (it can't know when an offline tap happened).
- **Statuses** present / rest / leave / absent, whole days only (the mockup's "1,25 j d'absence" needs part days: later, with MQ2). A non-present status drops the arrival time.
- **Who sees what:** a worker pulls only their own days (the record carries the linked member); owners and managers everyone's.
- **Screens:** `/tasks` shows "Je suis arrivé", then "Arrivé à 06:30" (`W-Tasks`); `/staff` shows the month grid (P R C A) and a form to set any day (`W-Staff` "Présence").
- Edits of a validated pay month are refused with T77.
**Size:** M

### T76: Advances (WF10)
**Description:** `SalaryAdvance` (employee, day, amount, month deducted), `workforce.recordAdvance`; card on `/staff`.
**AC:**
- [x] Workers never pull advances; amount is integer centimes > 0 (integration). (`workforce/advances.int.test.ts`; `e2e/advances.spec.ts` offline)

Done 2026-11-17 (branch `feat/t76-advances`), decisions taken without asking:
- **An advance is recorded once and never edited** (a correction is a new advance, or a different deduction month on the next one); deducted from the month the manager picks, the month it is given or later.
- **Workers never receive any advance,** their own included (W-Staff "Droits"); `money.read` decides.
- **Not posted to finance yet:** the accounts (advances to staff, cash) are for the accountant to confirm; see "Later".
- `/staff` shows the advances still to deduct (this month or later) and the form.
**Size:** S

### T77: Labour rules and monthly pay (WF11, WF12, §2)
**Description:** `LabourRules` (dated, source, no seed) owned by workforce, owner only; `domain/pay.ts` pure; pay table on `/staff`; `PayMonth` frozen by `workforce.validatePay`.
**AC:**
- [x] Unit: gross = wage × paid days; advances deducted; no rules → no deduction and `rulesMissing`; with rules (test fixture values, not real ones) → contributions with the cap, SMAG warning. (`workforce/domain/pay.test.ts`: no rules → contributions `null`, SMAG check `null`.)
- [x] Attendance edit in a validated month is refused (`PAY_MONTH_VALIDATED`). (`workforce/pay.int.test.ts`: attendance, check-in, advances and a second validation.)
- [x] `/staff` shows the "rates not entered" notice with no rules (Playwright). (`e2e/pay.spec.ts`, with the owner's validation)

Done 2026-11-17 (branch `feat/t77-pay`), decisions taken without asking:
- **No labour figure is in the code or the seed.** `LabourRules` holds what the owner types from a named source: SMAG per day, employee and employer rates on the capped part and on all gross pay (basis points), the monthly cap; every value optional, the source required. Dated, never edited; the version in force on the month's last day applies. The structure (a capped part and an uncapped part) is ours, to be confirmed with MQ2.
- **Pay** (`domain/pay.ts`, the same on the phone and the server): paid days = present + leave ⚠️ MQ2; gross = daily wage × paid days; employee contribution only when all four rates and the cap are entered; net = gross − employee contribution − the month's advances (since T124: advances recovered at most gross − deductions, net never negative); a warning when the daily wage is below the entered SMAG. Rounded half up per contribution ⚠️ MQ2. No income tax (MQ4).
- **Validation** (`workforce.validatePay`, owner only): the server recomputes the month from its own records and freezes the lines (`PayMonth`, one per farm and month); from then on that month's attendance, check-ins and advances are refused (`PAY_MONTH_VALIDATED`). Managers see the pay; workers receive neither pay nor rules.
- **Screen:** `/staff` "Paie": month, table (days, gross, employee contribution, advances, net, total), the rules in force with their source and the employer's share, or the "not entered" notice; "Valider la paie de …" and "Saisir le SMAG et les taux" for the owner.
- Not posted to finance and no payslip PDF (MQ3, "Later").
**Size:** M

### T78: CNSS declaration export (blocked: MQ3)
Not started until the file format is provided.

### T86: Trainings and work accidents (WF13)
**Description:** `StaffRecord` (kind training or accident), `workforce.addStaffRecord`; a "Formations et accidents" card on `/staff`.
**AC:**
- [x] Recorded once; workers refused and never pull a record, their own included; topic required for a training, what happened for an accident; a day in the future and other organisations refused (integration). (`workforce/staff-records.int.test.ts`)
- [x] A training and an accident recorded offline on `/staff` survive a reload and sync once (Playwright). (`e2e/staff-records.spec.ts`)

Done 2026-11-18 (branch `feat/t86-trainings-accidents`), decisions taken without asking:
- **Added to M4 after the fact:** SCOPE §16 lists them under workforce; SPEC-m4 had left them out only to keep M4 small. Now WF13.
- **One table, two kinds** (`StaffRecord`): a training has a topic (biosecurity, vaccination technique or other, the SCOPE §16 examples) and an optional note; an accident has what happened (required) and days off work if known.
- **Recorded once, never edited,** like advances; a wrong record stays, with a correcting one after it.
- **Workers never receive any record, their own included:** an accident is health data (`workforce.manage` decides, not `money.read`).
- **No legal step:** no declaration deadline, insurer form or reminder (MQ6).
- `/staff` shows the last ten records and the form, with a line saying only the owner and managers see them.
**Size:** S

### T124: Advance recovery capped at gross minus deductions (FQ14)
**Description:** The accountant's opinion of 2026-12-16 confirmed the payroll accounts (61711, 61741 / 3431, 4441, 4432; 4432 credited with the net due) and corrected one limit: the pay bears its deductions first, so a worker's advances are recovered at most up to gross − deductions, not up to the gross. Her example: 1 000,00 advanced on the 10th, the worker then absent, 1 000,00 gross with 45,00 employee contribution: 955,00 recovered, net 0,00, 45,00 still owed on 3431. `payFor` (`domain/pay.ts`, phone and server) applies the cap; the frozen line keeps `advancesCentimes` as the amount recovered and adds `advancesOwedCentimes`. Before T124 the line kept the whole advance and a negative net (−45,00 on `/staff`), while finance already took back only what the net left (`payMonthsChangedSince`), so the entries posted for such a month were already these: the change is in the pay line and the screen, not in the books.
**AC:**
- [x] For every worker and month, advances recovered ≤ gross − deductions and net ≥ 0: her example, no advance, below the cap, equal to the cap, above the gross (with and without rules), zero gross (unit). (`workforce/domain/pay.test.ts` "advances recovered at most gross − deductions")
- [x] The validated month posts balanced on the same accounts: her example D 61711 1 000,00 / C 3431 955,00 / C 4441 45,00, nothing on 4432 (unit). (`finance/domain/posting.test.ts` "FQ14: the accountant's example")
- [x] A month validated with an employee contribution freezes 143,25 recovered, 6,75 still owed and a zero net, and posts D 61711 / C 3431 / C 4441 with nothing on 4432; September's month without rates posts as before (integration). (`finance/pay-postings.int.test.ts` "FQ14"; `workforce/pay.int.test.ts` frozen line)
- [x] `/staff` "Paie" shows the advances recovered and, under them, what the worker still owes ("reste dû : …", fr and ar); managers and the owner only, as before (`money.read`). (`src/components/staff.tsx`; not covered by a Playwright test)

Done 2026-12-24 (branch `fix/t124-advance-recovery-cap`), decisions taken without asking:
- **The unrecovered part is not carried forward,** as before T124: an advance is deducted only from the month it names, so what a month doesn't cover stays on 3431 for a manual settlement; the platform records no repayment of an advance. Decided default, to review: whether it should roll into the next month's recovery.
- **Deductions today = the employee contribution only.** Income tax on wages (44525) is not withheld: still open with the product owner (MQ4). A future deduction line adds to `deductions` in `payFor`, where the cap is computed.
- **Months validated before T124 are not recomputed.** Their frozen lines keep the advance in full and may hold a negative net; finance still takes back only what their pay covered (`payMonthsChangedSince`), so their entries are unchanged.
- Holds while the employee's deductions don't exceed the gross: the rates form accepts up to 100 % on each of the two employee rates, so a typo could still make a negative net. Not changed here.
**Size:** S

### T80: Climate targets (CL1)
**Description:** `ClimateTargetSet` (dated, source, bands JSON) owned by climate, `climate.saveTargets` (owner), `domain/targets.ts` (`targetFor(sets, day, age)`, overlap check). `/climate/targets` shell.
**AC:**
- [x] Unit: latest `validFrom` ≤ day wins; overlapping bands refused; age outside every band → no target. (`climate/domain/targets.test.ts`, with the verdicts of T81 and the "out of range" rule of T82: they are the same small file.)
- [x] Manager refused; a set without source refused (integration). (`climate/targets.int.test.ts`; `e2e/climate-targets.spec.ts` offline)

Done 2026-11-17 (branch `feat/t80-climate-targets`), decisions taken without asking:
- **New light module `climate`** (`shared.ts`, `schema.ts`, `sync.ts`, `domain/targets.ts`); registered in the sync registry.
- **One target set = a dated version per organisation** with a required source and 1–30 age bands; each band may leave any bound empty (that side is never judged). Temperatures are tenths of °C, humidity whole %, ammonia whole ppm. Input bounds (−10 to 60 °C, 0–100 %, 0–500 ppm) only catch typos.
- **Per organisation, not per farm, house type or production type:** the broiler case first; per production type once M3 merges ("Later").
- **Permissions** `climate.manage` (owner: targets) and `climate.record` (everyone: readings, T81). Everyone pulls the targets, so a worker's phone judges a reading offline.
- **`/climate/targets`** (static shell, "Plus" → "Cibles de climat"): the set in force with its source, or "Aucune cible saisie…"; the owner's form adds bands. No CO₂ (the manual mockup has none; sensors are `iot`).
**Size:** M

### T81: Climate readings (CL2, CL3)
**Description:** `ClimateReading`, `climate.recordReading`; `domain/verdict.ts`; `/climate` shell (`K-Climate`): house, values, target at the batch's age, verdicts.
**AC:**
- [x] Unit: verdict below / within / above / no target per value. (`climate/domain/targets.test.ts`, since T80: the verdicts live with the targets.)
- [x] Out-of-bounds values refused on both sides; idempotent; isolated (integration). (`climate/readings.int.test.ts`; the phone's form refuses non-numbers.)
- [x] Reading recorded offline shows "aucune cible saisie" and syncs once (Playwright). (`e2e/climate.spec.ts`)

Done 2026-11-17 (branch `feat/t81-climate-readings`), decisions taken without asking:
- **A reading belongs to a house,** not a batch: it can be taken in an empty house; it is judged only when the house has an open batch that day (its age picks the band).
- **`climate` reaches houses through `flock`** (`flock` re-exports `farm-registry.houseOf`): the capability map gives `climate` only `flock` and `notifications`.
- **Day and time** default to now on the farm clock and can be changed (a reading noted on paper and typed later); never a future day. Temperatures typed with one decimal ("24,5"), stored in tenths.
- **Every member pulls every reading** (no money): the history (T84) and the verdicts work on any phone.
- **`/climate`** (static shell, "Plus" → "Climat des bâtiments", replacing the targets link, which is now on this screen): house, the batch's age, the values with the target and a live verdict under each, the "out of range" banner after saving. The mockup's weather card is not built (external service: ask first).
**Size:** M

### T82: Climate alerts (CL4)
**Description:** in `recordReading`, an out-of-target verdict calls `notifications.notify` (owner, manager, urgent) in the same transaction. Templates in `ar.json` / `fr.json`.
**AC:**
- [x] One notification per out-of-range reading, none without targets, none on a replayed mutation (integration). (`climate/alerts.int.test.ts`, also none for a house without a batch; `e2e/climate-alert.spec.ts`: banner on the phone, notification in the inbox.)

Done 2026-11-17 (branch `feat/t82-climate-alerts`), decisions taken without asking:
- **The server judges with the same domain rule as the phone** (`targetFor`, `verdicts`, `outOfRange`), using the age of the batch in the house that day (`flock.batchPlacedInHouseOn`), then `notifications.notify` in the reading's transaction: the inbox row is the outbox, push after commit (poultry-ddd §4).
- **Recipients:** owners and managers, **urgent** (it ignores quiet hours: a hot house at night can't wait). One alert per out-of-range reading; no grouping or repeat limit yet: if managers find it noisy, a cool-down per house is the next step.
- **New template `climateOutOfRange`** (title: the house; body: age and the values). The values travel as a short text with units, the same in both languages.
- No WhatsApp or call escalation (MQ5, OQ2).
**Size:** S

### T83: Power cuts (CL5)
**Description:** `PowerCut`, `climate.startPowerCut` / `endPowerCut`; "Coupure de courant" on `/climate`; urgent notification on start.
**AC:**
- [x] A second open cut on the farm is refused (`POWER_CUT_OPEN`); end before start refused (integration). (`climate/power-cuts.int.test.ts`: `CUT_END_BEFORE_START`, ending twice `ALREADY_DONE`, other organisations `NOT_FOUND`.)
- [x] Started offline, ended, synced (Playwright). (`e2e/power-cut.spec.ts`)

Done 2026-11-17 (branch `feat/t83-power-cuts`), decisions taken without asking:
- **A cut belongs to a farm** (the selected house's farm), with the phone's instants (UTC); `flock` re-exports `farm-registry.farmBelongsTo` for `climate`.
- **Starting it notifies owners and managers, urgently** (template `powerCut`, the farm-clock time); ending it doesn't. A worker's phone can't know whether the start reached the server before it ends: if both sync together, the alert still goes out.
- **Generator details when the power is back:** started or not, seconds to start, diesel in millilitres (typed in litres, "18,5" → 18 500 ml, from the digits). The mockup's "next no-load test" is a routine (T72), not code.
- No escalation chain (MQ5, OQ2).
**Size:** S

### T84: Climate history (CL6)
**Description:** last readings and cuts per house on `/climate`.
**AC:**
- [x] The last 10 readings with verdicts and the last 5 cuts with their duration (Playwright). (`e2e/climate-history.spec.ts`)

Done 2026-11-17 (branch `feat/t84-climate-history`), decisions taken without asking:
- **Computed on the phone** from the records it already has: no new table, mutation or server code. A past reading is judged with the targets in force on its day and the age of the batch that was in the house then (closed batches included), the same rule as the server's alert.
- **Readings per house, cuts per farm** (the selected house's farm); only ended cuts, newest first, with the generator line when it started.
- A chart of the day's readings is left for later: the list answers "was it too hot this week", and a chart library would cost JS.
**Size:** S

### T133: The worker's tasks on the home (WF8)
**Description:** the owner's decision of 2026-12-28: the tasks of the day are on "Aujourd'hui" itself, not only on `/tasks`. The read, the rule and the list with its tick move from `tasks.tsx` to `components/day-tasks.tsx` (`useDay`, `farmTasks`, `TaskList`), used by `/tasks` as before and by `MyTasks`, a section of the home (`today.tsx`: `/dashboard` and its offline shell `/today`). No new mutation, table, migration or permission.
**AC:**
- [x] A worker linked to an employee sees their own routine on the home ("Mes tâches du jour"), not another employee's, ticks it there offline; after a reload still offline it is still ticked; online it reaches the server once, the tasks screen shows it done ("1 faites sur 2"), and a second sync adds nothing (Playwright). (`e2e/my-tasks.spec.ts` "a worker ticks their own task on the home offline…")
- [x] A worker who is staff but has no routine or one-off task of their own today sees no section (Playwright). (same test, before the routine is added)
- [x] The section links to `/tasks` ("Tout voir") (same test). The list and the tick are `/tasks`' own component (`TaskList`), so the same labels, `aria-pressed` and 44 px tick button; `e2e/my-tasks.spec.ts`' first test still covers `/tasks` (the 44 px size is not measured by a test).
- [x] Messages in French and Arabic (`Today.myTasks`); `src/i18n` tests pass.

Done 2026-12-28 (branch `feat/t133-tasks-on-home`). Decided defaults, to review:
- **Only the member's own routines and one-off tasks** are on the home: the day's entry and the vaccines are already the home's cards (one per house, for every member who records), so they are not listed a second time.
- **Own tasks only, for every role:** a member linked to an active employee sees the tasks assigned to that employee, owner and manager included; a member who is not staff (most owners) sees nothing new, though `/tasks` shows them the whole farm's list. The roles whose phone has no routine (vet, accountant) get no section and no read.
- **Every farm where the member is staff,** in one list (each task keeps its farm for the tick); `/tasks` shows one farm at a time.
- **No progress card, check-in or greeting on the home:** those stay on `/tasks`, one tap away.
- **The home reads only what the ticked tasks need** (farms, houses, batches, employees, routines, one-off tasks, ticks, reassignments), not the entry, vaccination and attendance history `/tasks` reads. `useDay` reads through `recordsOf` (one read per entity) instead of `anyOf`, for `/tasks` too: the same records.
- Bundle sizes not measured here: `/dashboard` and `/today` have no budget test (`e2e/budget.spec.ts` covers `/login` and `/batches`, which this does not touch).
**Size:** S

### ✅ Checkpoint M4
- [ ] The owner gave the sources for MQ1 and MQ2 and entered them; the pilot farm's manager used routines for a week.
- [ ] SPEC-m4 §9 criteria met. (§9.1 is `e2e/m4-journey.spec.ts`: one worker, offline, checks in, ticks a task, two readings, a power cut, synced once and not duplicated by a second sync. §9.2–9.4 are each task's tests.)

## Later

- T78 CNSS export and payslips (MQ3), income tax (MQ4).
- Work accident declarations and their deadlines (MQ6).
- ~~Targets per production type.~~ Done 2026-11-20 (branch `feat/climate-per-type`): a target set may name a production type; a batch is judged by the newest set for its type, else by the sets for every type (the existing ones). Ages are the birds' (`ageOfBatch`: hens placed at 18 weeks are 126 days old that day), on the server and the phone; `/climate/targets` lists the general set, then each type with its own. Routines' age windows and the task cards' ages came the same day (branch `fix/routine-age`): the birds' age too, on the phone (`dayTasks`) and the server (`batchInHouseOn`).
- sensors and controllers (`iot`), escalation chain (MQ5, OQ2), weather alerts (external service: ask first).
- ~~Pay posted to finance.~~ Done 2026-11-20 (branch `feat/pay-postings`), accounts confirmed by the accountant's opinion of 2026-12-16 (FQ14): an advance posts D 3431 / C 5161 (CA: M4 records no payment method, so the cash box); a validated pay month posts on its last day in OD: D 6171 gross, C 3431 the advances taken back, C 4441 the employee's CNSS share and D 6174 / C 4441 the employer's (only once the rates are entered, MQ3), C 4432 the net. Labels from the PCA text. Advances beyond a worker's pay stay owed on 3431 (only what the pay covers is taken back, so the entry always balances); with the employee contribution entered that already meant gross − contribution, since the net it clamps is after the contribution, and since T124 `payFor` itself stops at gross − deductions. Wages paid came the same day (branch `feat/wages-paid`): once a month is validated, the owner records it paid on `/staff`, from the cash box or the bank, once per farm and month (`workforce.payWages`, `PayPayment`); finance posts D 4432 / C 5161 or 5141, and until then the treasury schedule counts the net as due at the month's end. Pay is also shared over batches in the results (branch `feat/pay-allocation`): a validated month's gross plus the employer's CNSS share (when entered) is spread by bird-days over that farm's batches of the month, like a common charge, and frozen with them at closing.
- ~~Workforce tasks on the "Aujourd'hui" home itself (UI session).~~ Done 2026-12-28 (branch `feat/t133-tasks-on-home`, T133): the member's own routines and one-off tasks of the day, ticked on the home offline as on `/tasks`.
