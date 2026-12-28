"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { sectionHead } from "@/components/layout";
import { SaveStatus } from "@/components/save-status";
import { field } from "@/components/ui";
import { Link } from "@/i18n/navigation";
import { farmDayOf } from "@/lib/kernel/farm-day";
import type { FarmDto, HouseDto } from "@/modules/farm-registry/schema";
import type { BatchDto, DailyEntryDto } from "@/modules/flock/shared";
import type { VaccinationDto } from "@/modules/health/shared";
import type { ReferenceData } from "@/modules/reference-data/schema";
import { dayTasks, taskAssignmentId, taskDoneId, tickable, WORKFORCE_MUTATIONS as W, type DayTask, type EmployeeDto, type OneOffTask, type Routine, type TaskAssignmentDto, type TaskDoneDto } from "@/modules/workforce/shared";
import { cachedReference, localDb, recordsOf, type Scope } from "@/offline/db";
import { writeLocal } from "@/offline/outbox";

// SPEC-m4 WF4, WF6, WF8: the day's tasks as the phone computes them (the server's rule, workforce/domain/tasks.ts), their
// list and their ticks. Shared by /tasks (tasks.tsx) and the home (T133), in their own file: the home ships this, not
// the routine and one-off forms.

type Write = (mutation: { type: string; payload: unknown }, entity: string, id: string, data: object | null) => Promise<boolean>;

/** The phone's records of these entities and the reference (vaccine names), and a write that says whether it was kept. */
export function useDay(scope: Scope, entities: readonly string[]) {
  const db = localDb(scope);
  const records = useLiveQuery(() => recordsOf(db, entities), [scope.userId, scope.organizationId]);
  const reference = useLiveQuery(() => cachedReference().then((r) => r ?? null), []);
  const [message, setMessage] = useState<string>();
  if (!records || reference === undefined) return null;
  const of = <T,>(entity: string) => records.filter((r) => r.entity === entity).map((r) => r.data as T);
  const write: Write = async (mutation, entity, id, data) => {
    try {
      await writeLocal(db, mutation, { entity, id, data });
      setMessage("Farms.saved");
      return true;
    } catch {
      setMessage("Farms.saveFailed"); // QuotaExceededError: never pretend it was saved
      return false;
    }
  };
  return { of, reference, message, write };
}

/** WF4, WF7: a farm's tasks on the day; WF8: the signed-in member's employee on that farm, if they are one. */
export function farmTasks(of: <T>(entity: string) => T[], farmId: string, day: string, userId: string) {
  const employees = of<EmployeeDto>("employee");
  const tasks = dayTasks(farmId, day, {
    batches: of<BatchDto>("batch"),
    entries: of<DailyEntryDto>("dailyEntry"),
    vaccinations: of<VaccinationDto>("vaccination"),
    employees,
    routines: of<Routine>("routine"),
    oneOffs: of<OneOffTask>("oneOffTask"),
    done: of<TaskDoneDto>("taskDone"),
    assignments: of<TaskAssignmentDto>("taskAssignment"),
  });
  return { tasks, me: employees.find((e) => e.userId === userId && e.farmId === farmId && !e.leftOn) };
}

/**
 * The day's tasks: a routine or one-off task is ticked here (WF6), an entry or a vaccine opens its batch. With `staff`
 * (owners and managers): who does each, and the select that gives today's task to someone else (WF7).
 */
export function TaskList({ tasks, today, scope, houses, employees, products, staff, write }: { tasks: DayTask[]; today: string; scope: Scope; houses: HouseDto[]; employees: EmployeeDto[]; products: ReferenceData["products"]; staff?: EmployeeDto[]; write: Write }) {
  const t = useTranslations();
  const locale = useLocale();
  const house = (id: string | null) => (id === null ? t("Staff.wholeFarm") : (houses.find((h) => h.id === id)?.name ?? ""));
  const product = (id: string | null) => products.find((p) => p.id === id);
  const label = (task: DayTask) =>
    task.kind === "entry"
      ? t("Tasks.entry", { house: house(task.houseId) })
      : task.kind === "vaccine"
        ? `${(locale === "ar" ? product(task.productId)?.nameAr : product(task.productId)?.nameFr) ?? task.productId} · ${house(task.houseId)}`
        : `${task.title} · ${house(task.houseId)}`;
  const why = (task: DayTask) =>
    [
      task.kind === "vaccine" ? t(task.late ? "Tasks.late" : "Tasks.vaccine") : task.kind === "oneoff" ? t("Tasks.oneOff") : null,
      task.everyDays !== null ? t("Tasks.every", { count: task.everyDays }) : null,
      task.age !== null ? t("Tasks.age", { day: String(task.age) }) : null,
    ].filter(Boolean).join(" · ");
  const names = (ids: string[]) => ids.map((id) => employees.find((e) => e.id === id)?.name).filter(Boolean).join(", ") || t("Tasks.nobody");

  return (
    <ol aria-label={t("Tasks.today")} className="flex flex-col rounded-[18px] bg-card px-3.5 py-1">
      {tasks.map((task) => {
        const body = (
          <>
            <span className="w-11 shrink-0 text-[13px] text-ink-2">{task.time ?? ""}</span>
            <span className="flex flex-1 flex-col">
              <b className={`text-[15px] font-semibold ${task.done ? "text-ink-2" : ""}`}>{label(task)}</b>
              <span className="text-xs text-muted">{why(task)}</span>
              {staff && <span className="text-xs text-muted">{t("Tasks.for", { names: names(task.assignees) })}</span>}
            </span>
          </>
        );
        const mark = `grid size-[34px] shrink-0 place-items-center rounded-full text-sm font-bold ${task.done ? "bg-ink-2 text-shell" : "bg-line"}`;
        const id = taskDoneId(task.key, today);
        const tick = { id, farmId: task.farmId, key: task.key, day: today };
        const toggle = () =>
          task.done
            ? write({ type: W.untickTask, payload: { id } }, "taskDone", id, null)
            : write({ type: W.tickTask, payload: tick }, "taskDone", id, { ...tick, byUserId: scope.userId });
        // WF6: routines and one-off tasks are ticked here; an entry or a vaccine is done by recording it on its batch.
        const assign = (employeeId: string) => {
          const a: TaskAssignmentDto = { id: taskAssignmentId(scope.organizationId, task.key, today), farmId: task.farmId, key: task.key, day: today, employeeId };
          return write({ type: W.assignTask, payload: a }, "taskAssignment", a.id, a);
        };
        return (
          // From lg the assignee select sits at the row's end, compact (tasks/plan-ui-cleanup.md §4).
          <li key={task.key} className="flex flex-col border-t border-line py-1 first:border-t-0 lg:flex-row lg:items-center lg:gap-4">
            <span className="flex min-h-[62px] items-center gap-3 lg:min-h-12 lg:flex-1">
            {tickable(task.key) ? (
              <>
                <span className="flex flex-1 items-center gap-3">{body}</span>
                <button type="button" onClick={toggle} aria-pressed={task.done} aria-label={t("Tasks.tick", { task: label(task) })} className={`${mark} min-h-11 min-w-11`}>
                  {task.done ? "✓" : ""}
                </button>
              </>
            ) : (
              <Link href={{ pathname: "/batches", hash: task.batchId ?? "" }} className="flex flex-1 items-center gap-3">
                {body}
                <span className={mark} aria-label={t(task.done ? "Tasks.done" : "Tasks.todo")}>{task.done ? "✓" : ""}</span>
              </Link>
            )}
            </span>
            {/* WF7: today's task given to someone else; the list below "Pour" follows. */}
            {staff && staff.length > 0 && (
              <select
                aria-label={t("Tasks.assign", { task: label(task) })}
                value={task.assignees.length === 1 ? task.assignees[0] : ""}
                onChange={(e) => e.target.value && assign(e.target.value)}
                className={`${field} mb-2 min-h-11 text-base lg:mb-0 lg:w-40 lg:shrink-0`}
              >
                <option value="">{t("Tasks.assignTo")}</option>
                {staff.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// T133: the home reads no entry, vaccination or attendance history: it lists only the tasks that are ticked.
const HOME = ["farm", "house", "batch", "employee", "routine", "oneOffTask", "taskDone", "taskAssignment"];

/**
 * T133, on the home: the signed-in member's own routines and one-off tasks of the day, on every farm where they are an
 * employee (WF8), ticked as on /tasks. Their entries and vaccines are already the home's cards. No task, no section.
 */
export function MyTasks(scope: Scope) {
  const t = useTranslations();
  const day = useDay(scope, HOME);
  if (!day) return null;
  const today = farmDayOf(new Date());
  const mine = day.of<FarmDto>("farm").flatMap((farm) => {
    const { tasks, me } = farmTasks(day.of, farm.id, today, scope.userId);
    return me ? tasks.filter((x) => tickable(x.key) && x.assignees.includes(me.id)) : [];
  });
  if (mine.length === 0) return null;
  return (
    <section aria-labelledby="my-tasks" className="flex flex-col gap-3">
      <div className={sectionHead}>
        <h2 id="my-tasks" className="text-[17px] font-semibold">{t("Today.myTasks")}</h2>
        <Link href="/tasks" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">{t("Today.seeAll")}</Link>
      </div>
      <SaveStatus message={day.message} />
      <TaskList tasks={mine} today={today} scope={scope} houses={day.of<HouseDto>("house")} employees={day.of<EmployeeDto>("employee")} products={day.reference?.data.products ?? []} write={day.write} />
    </section>
  );
}
