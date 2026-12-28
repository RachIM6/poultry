"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { v7 as uuidv7 } from "uuid";
import { farmTasks, TaskList, useDay } from "@/components/day-tasks";
import { useInline } from "@/components/focus";
import { empty, formActions, sectionHead, sectionTitle, split } from "@/components/layout";
import { Scoped } from "@/components/scoped";
import { Sheet } from "@/components/sheet";
import { card, danger, field, ghost, primary, secondarySm } from "@/components/ui";
import { SaveStatus } from "@/components/save-status";
import { formatDay } from "@/lib/format";
import { farmDayOf, farmMinutesOf, type FarmDay } from "@/lib/kernel/farm-day";
import { can } from "@/lib/permissions";
import type { FarmDto, HouseDto } from "@/modules/farm-registry/schema";
import { attendanceId, WORKFORCE_MUTATIONS as W, type AttendanceDto, type EmployeeDto, type OneOffTask, type Routine } from "@/modules/workforce/shared";
import type { Scope } from "@/offline/db";

// SPEC-m4 WF4–WF8 on the static /tasks shell (W-Tasks), offline. The day's list is computed on the phone by the same
// rule as the server (workforce/domain/tasks.ts); the owner and managers add routines and one-off tasks here.

export const TasksScreen = () => <Scoped>{(scope) => <Tasks {...scope} />}</Scoped>;

const ENTITIES = ["farm", "house", "batch", "dailyEntry", "vaccination", "employee", "routine", "oneOffTask", "taskDone", "taskAssignment", "attendance"];

function Tasks(scope: Scope) {
  const t = useTranslations();
  const day = useDay(scope, ENTITIES);
  const [farmId, setFarmId] = useState<string>();
  if (!day) return null;

  const { of, reference, message, write } = day;
  const farms = of<FarmDto>("farm");
  if (farms.length === 0) return <p>{t("Farms.none")}</p>;
  const farm = farms.find((f) => f.id === farmId) ?? farms[0];
  const houses = of<HouseDto>("house");
  const employees = of<EmployeeDto>("employee");
  const routines = of<Routine>("routine");
  const today = farmDayOf(new Date());
  const manage = can(scope, "workforce.manage");
  // WF8: a worker sees their own tasks; owners and managers see the farm's, with who does each.
  const { tasks, me } = farmTasks(of, farm.id, today, scope.userId);
  const shown = manage || !me ? tasks : tasks.filter((x) => x.assignees.includes(me.id));
  const doneCount = shown.filter((x) => x.done).length;
  const staff = employees.filter((e) => e.farmId === farm.id && e.startedOn <= today && (!e.leftOn || today < e.leftOn));
  // WF9: today's check-in of the signed-in worker, kept on the phone until it syncs.
  const mine = me && of<AttendanceDto>("attendance").find((x) => x.employeeId === me.id && x.day === today);
  const arrived = mine?.status === "present" ? (mine.arrivedAt ?? "") : null;

  const house = (id: string | null) => (id === null ? t("Staff.wholeFarm") : (houses.find((h) => h.id === id)?.name ?? ""));
  const checkIn = () => {
    if (!me) return;
    const m = farmMinutesOf(new Date());
    const time = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const a: AttendanceDto = { id: attendanceId(me.id, today), farmId: farm.id, employeeId: me.id, day: today, status: "present", arrivedAt: time, userId: scope.userId };
    return write({ type: W.checkIn, payload: { id: a.id, employeeId: me.id, day: today, time } }, "attendance", a.id, a);
  };

  return (
    <>
      {farms.length > 1 && (
        <select aria-label={t("Staff.farm")} value={farm.id} onChange={(e) => setFarmId(e.target.value)} className={`${field} lg:max-w-xs`}>
          {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      )}
      {me && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-lg font-semibold">{t("Tasks.hello", { name: me.name })}</p>
          {arrived ? (
            <span className="rounded-full bg-olive-soft px-3 py-1.5 text-[13px] font-medium text-olive">{t("Attendance.arrivedAt", { time: arrived })}</span>
          ) : (
            <button type="button" onClick={checkIn} className={secondarySm}>{t("Attendance.checkIn")}</button>
          )}
        </div>
      )}
      {!manage && !me && <p className={card}>{t("Tasks.notStaff")}</p>}
      {/* Wide screens, for those who assign: the day's list, and the tasks to add and the routines beside it.
          data-assign widens the page (tasks/page.tsx), in CSS: the worker's list stays narrow. */}
      <div data-assign={manage || undefined} className={manage ? split : "flex flex-col gap-5"}>
        <div className="flex flex-col gap-5">
          {shown.length > 0 && (
            <section aria-label={t("Tasks.progress")} className="flex items-center justify-between rounded-[18px] bg-ink px-4 py-3.5 text-shell">
              <span className="flex flex-col">
                <span className="text-[13px] text-sand">{t("Nav.today")}</span>
                <b className="text-xl font-semibold">{t("Tasks.doneOf", { done: String(doneCount), total: String(shown.length) })}</b>
              </span>
              <span className="flex gap-1" aria-hidden="true">
                {shown.map((x) => <span key={x.key} className={`h-2 w-[18px] rounded-sm ${x.done ? "bg-sand" : "bg-shell/20"}`} />)}
              </span>
            </section>
          )}
          <SaveStatus message={message} />
          {shown.length === 0 ? (
            <p className={card}>{t("Tasks.none")}</p>
          ) : (
            <TaskList tasks={shown} today={today} scope={scope} houses={houses} employees={employees} products={reference?.data.products ?? []} staff={manage ? staff : undefined} write={write} />
          )}
          <p className="text-[13px] text-ink-2">{t("Tasks.source")}</p>
        </div>

        {manage && (
          <div className="flex flex-col gap-5">
            <OneOffs
              farm={farm}
              houses={houses}
              employees={employees}
              today={today}
              tasks={of<OneOffTask>("oneOffTask").filter((o) => o.farmId === farm.id && o.day >= today && !o.cancelled)}
              house={house}
              onCancel={(o) => write({ type: W.cancelTask, payload: { id: o.id } }, "oneOffTask", o.id, { ...o, cancelled: true })}
              onSave={(o) => write({ type: W.addTask, payload: o }, "oneOffTask", o.id, o)}
            />
            <Routines farm={farm} routines={routines} houses={houses} employees={employees} today={today} house={house} onSave={(r) => write({ type: W.saveRoutine, payload: r }, "routine", r.id, r)} />
          </div>
        )}
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

type Place = { farm: FarmDto; houses: HouseDto[]; employees: EmployeeDto[] };
type Where = { houseId: string | null; time: string | null; employeeId: string | null };

/** House, time and assignee: the same three fields for a one-off task and a routine (prefilled when editing one). */
function PlaceFields({ farm, houses, employees, value }: Place & { value?: Where }) {
  const t = useTranslations();
  return (
    <>
      <Field label={t("Tasks.house")}>
        {(id) => (
          <select id={id} name="houseId" defaultValue={value?.houseId ?? ""} className={field}>
            <option value="">{t("Staff.wholeFarm")}</option>
            {houses.filter((h) => h.farmId === farm.id).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        )}
      </Field>
      <Field label={t("Tasks.time")}>{(id) => <input id={id} name="time" type="time" defaultValue={value?.time ?? ""} className={field} />}</Field>
      <Field label={t("Tasks.assignee")}>
        {(id) => (
          <select id={id} name="employeeId" defaultValue={value?.employeeId ?? ""} className={field}>
            <option value="">{t("Tasks.auto")}</option>
            {employees.filter((e) => e.farmId === farm.id && !e.leftOn).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        )}
      </Field>
    </>
  );
}

const placeOf = (data: FormData, farmId: string) => ({
  farmId,
  houseId: String(data.get("houseId") || "") || null,
  time: String(data.get("time") || "") || null,
  employeeId: String(data.get("employeeId") || "") || null,
});

// The planned tasks and the routines: dense rows in one card, each with its short actions (the title in their names).
const rows = `${card} gap-0 py-1`;
const rowLine = "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line py-2 first:border-t-0";

/**
 * WF5: the one-off tasks still to come, each cancelled after a confirmation (it then leaves the day's list); a new one
 * is added in a sheet (tasks/plan-ui-cleanup.md §2.7).
 */
function OneOffs({ tasks, house, today, onCancel, onSave, ...place }: Place & { tasks: OneOffTask[]; house: (id: string | null) => string; today: string; onCancel: (o: OneOffTask) => Promise<boolean>; onSave: (o: OneOffTask) => Promise<boolean> }) {
  const t = useTranslations();
  const locale = useLocale();
  const id = useId();
  const { open, opener, close } = useInline<"add">();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className={sectionHead}>
        <h2 id={id} className={sectionTitle}>{t("Tasks.planned")}</h2>
        <button type="button" aria-haspopup="dialog" {...opener("add")} className={secondarySm}>{t("Tasks.add")}</button>
      </div>
      {tasks.length === 0 ? (
        <p className={empty}>{t("Tasks.noPlanned")}</p>
      ) : (
        <ul aria-label={t("Tasks.planned")} className={rows}>
          {tasks.sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? "").localeCompare(b.time ?? "")).map((o) => (
            <li key={o.id} className={rowLine}>
              <span className="flex min-w-0 flex-1 flex-col">
                <b className="font-semibold">{o.title} · {house(o.houseId)}</b>
                <span className="text-sm text-ink-2">{formatDay(o.day as FarmDay, locale)}{o.time ? ` · ${o.time}` : ""}</span>
              </span>
              <button type="button" onClick={() => confirm(t("Tasks.cancelConfirm", { title: o.title })) && onCancel(o)} aria-label={t("Tasks.cancelTask", { title: o.title })} className={ghost}>
                {t("Tasks.cancelShort")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={open === "add"} onClose={close} title={t("Tasks.add")}>
        <OneOffForm {...place} today={today} onSave={(o) => onSave(o).then((saved) => (saved && close(), saved))} />
      </Sheet>
    </section>
  );
}

function OneOffForm({ today, onSave, ...place }: Place & { today: string; onSave: (o: OneOffTask) => Promise<boolean> }) {
  const t = useTranslations();
  const [key, setKey] = useState(0); // a new key empties the form after a save
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const saved = await onSave({ id: uuidv7(), ...placeOf(data, place.farm.id), day: String(data.get("day")), title: String(data.get("title")).trim(), cancelled: false });
    if (saved) setKey((k) => k + 1);
  };
  return (
    <form key={key} onSubmit={submit} className="flex flex-col gap-3" aria-label={t("Tasks.add")}>
      <Field label={t("Tasks.task")}>{(id) => <input id={id} name="title" required maxLength={120} className={field} />}</Field>
      <Field label={t("Tasks.day")}>{(id) => <input id={id} name="day" type="date" required min={today} defaultValue={today} className={field} />}</Field>
      <PlaceFields {...place} />
      <div className={formActions}><button type="submit" className={primary}>{t("Tasks.addSave")}</button></div>
    </form>
  );
}

function Routines({ routines, today, house, onSave, ...place }: Place & { routines: Routine[]; today: string; house: (id: string | null) => string; onSave: (r: Routine) => Promise<boolean> }) {
  const t = useTranslations();
  const locale = useLocale();
  const id = useId();
  const { open, opener, close } = useInline<string>(); // "new", or the id of the routine being edited
  const active = routines.filter((r) => r.farmId === place.farm.id && (r.stopOn === null || r.stopOn > today)).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
  const editing = active.find((r) => r.id === open) ?? null;

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className={sectionHead}>
        <h2 id={id} className={sectionTitle}>{t("Tasks.routines")}</h2>
        <button type="button" aria-haspopup="dialog" {...opener("new")} className={secondarySm}>{t("Tasks.addRoutine")}</button>
      </div>
      {active.length === 0 ? (
        <p className={empty}>{t("Tasks.noRoutines")}</p>
      ) : (
        <ul className={rows} aria-label={t("Tasks.routines")}>
          {active.map((r) => (
            <li key={r.id} className={rowLine}>
              <span className="flex min-w-0 flex-1 flex-col">
                <b className="font-semibold">{r.time ? `${r.time} · ` : ""}{r.title} · {house(r.houseId)}</b>
                <span className="text-sm text-ink-2">
                  {t("Tasks.every", { count: r.everyDays })} · {r.fromAge !== null ? t("Tasks.fromAge", { day: String(r.fromAge) }) : t("Tasks.fromDay", { date: r.startOn ? formatDay(r.startOn as FarmDay, locale) : "" })}
                </span>
              </span>
              <span className="flex flex-wrap gap-2">
                <button type="button" aria-haspopup="dialog" aria-label={t("Tasks.edit", { title: r.title })} {...opener(r.id)} className={secondarySm}>{t("Tasks.editShort")}</button>
                <button type="button" aria-label={t("Tasks.stop", { title: r.title })} onClick={() => onSave({ ...r, stopOn: today })} className={ghost}>{t("Tasks.stopShort")}</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={open !== undefined} onClose={close} title={editing ? t("Tasks.edit", { title: editing.title }) : t("Tasks.addRoutine")}>
        <RoutineForm key={open} routine={editing} today={today} place={place} onSave={(r) => onSave(r).then((saved) => saved && close())} onCancel={close} />
      </Sheet>
    </section>
  );
}

/** WF5: a new routine, or an edit of one. `saveRoutine` replaces the whole routine, so the edit form is the add form prefilled. */
function RoutineForm({ routine, today, place, onSave, onCancel }: { routine: Routine | null; today: string; place: Place; onSave: (r: Routine) => Promise<unknown>; onCancel: () => void }) {
  const t = useTranslations();
  const [from, setFrom] = useState<"day" | "age">(routine?.fromAge != null ? "age" : "day");
  const [error, setError] = useState<string>();
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const where = placeOf(data, place.farm.id);
    if (from === "age" && where.houseId === null) return setError("errors.HOUSE_REQUIRED");
    // SaveRoutine's ranges, on the phone: never queued to be refused at sync
    const everyDays = Number(data.get("everyDays"));
    const fromAge = from === "age" ? Number(data.get("fromAge")) : null;
    if (!(everyDays >= 1 && everyDays <= 365)) return setError("errors.EVERY_DAYS_RANGE");
    if (fromAge !== null && !(fromAge >= 0 && fromAge <= 800)) return setError("errors.FROM_AGE_RANGE");
    setError(undefined);
    await onSave({
      id: routine?.id ?? uuidv7(),
      ...where,
      title: String(data.get("title")).trim(),
      everyDays,
      startOn: from === "day" ? String(data.get("startOn")) : null,
      fromAge,
      stopOn: routine?.stopOn ?? null, // a stop day already set stays; "Arrêter" sets it
    });
  };
  const label = routine ? t("Tasks.edit", { title: routine.title }) : t("Tasks.addRoutine");
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={label}>
      <Field label={t("Tasks.task")}>{(id) => <input id={id} name="title" required maxLength={120} defaultValue={routine?.title} className={field} />}</Field>
      <Field label={t("Tasks.everyDays")}>{(id) => <input id={id} name="everyDays" inputMode="numeric" pattern="\d+" dir="ltr" required defaultValue={routine?.everyDays ?? 1} className={field} />}</Field>
      <fieldset className="flex flex-col gap-1">
        <legend>{t("Tasks.from")}</legend>
        <label className="flex min-h-11 items-center gap-3"><input type="radio" checked={from === "day"} onChange={() => setFrom("day")} className="size-5" />{t("Tasks.fromCalendar")}</label>
        <label className="flex min-h-11 items-center gap-3"><input type="radio" checked={from === "age"} onChange={() => setFrom("age")} className="size-5" />{t("Tasks.fromBatch")}</label>
      </fieldset>
      {from === "day" ? (
        <Field label={t("Tasks.startOn")}>{(id) => <input id={id} name="startOn" type="date" required defaultValue={routine?.startOn ?? today} className={field} />}</Field>
      ) : (
        <Field label={t("Tasks.fromAgeLabel")}>{(id) => <input id={id} name="fromAge" inputMode="numeric" pattern="\d+" dir="ltr" required defaultValue={routine?.fromAge ?? undefined} className={field} />}</Field>
      )}
      <PlaceFields {...place} value={routine ?? undefined} />
      {from === "age" && <p className="text-sm text-ink-2">{t("Tasks.needsHouse")}</p>}
      {error && <p role="alert" className={danger}>{t(error)}</p>}
      <div className={formActions}>
        <button type="submit" className={primary}>{t("Tasks.saveRoutine")}</button>
        <button type="button" onClick={onCancel} className={ghost}>{t("Receivables.cancel")}</button>
      </div>
    </form>
  );
}
