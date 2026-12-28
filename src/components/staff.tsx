"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { v7 as uuidv7 } from "uuid";
import { Scoped } from "@/components/scoped";
import { addMonths, MonthSelect } from "@/components/month-select";
import { useFieldError, useInline } from "@/components/focus";
import { dataTable, dataTableWrap, empty, fields2, formActions, num, row, rowHead, rowTable, sectionHead, sectionTitle } from "@/components/layout";
import { Pager } from "@/components/pager";
import { pageOf, pickTab, TABLE_PAGE } from "@/components/paging";
import { Sheet } from "@/components/sheet";
import { Tabs } from "@/components/tabs";
import { card, danger, field, ghost, primary, primarySm, secondary, secondarySm } from "@/components/ui";
import { SaveStatus } from "@/components/save-status";
import { TreasuryChoice } from "@/components/treasury-choice";
import { formatDay, formatMoney } from "@/lib/format";
import { formatMonth } from "@/lib/format-month";
import { farmDayOf, type FarmDay } from "@/lib/kernel/farm-day";
import { parseCentimes, typedCentimes } from "@/lib/kernel/money";
import { can } from "@/lib/permissions";
import type { FarmDto, HouseDto } from "@/modules/farm-registry/schema";
import { treasuryKindOfMethod, type TreasuryAccountDto } from "@/modules/finance/shared";
import { ATTENDANCE, attendanceId, JOBS, monthEnd, payFor, payMonthId, rulesOn, TRAINING_TOPICS, WORKFORCE_MUTATIONS as W, type AdvanceDto, type AttendanceDto, type EmployeeDto, type LabourRules, type PayLine, type PayMonthDto, type PayPaymentDto, type StaffRecordDto, PAY_FROM, payPaymentId } from "@/modules/workforce/shared";
import { localDb, type Scope } from "@/offline/db";
import { writeLocal } from "@/offline/outbox";

// SPEC-m4 WF1–WF3 on the static /staff shell (W-Staff), offline: the employees of each farm, added and edited by the
// owner or a manager, read by the accountant (SPEC-m5 PA5). The server links the member who signs in with the employee's phone.

export const StaffScreen = () => <Scoped>{(scope) => <Staff {...scope} />}</Scoped>;

const HISTORY = 23; // the attendance and pay month selects go back two years, this month included
// tasks/plan-ui-cleanup.md §4: one part of the page at a time, as query tabs (?tab=); the accountant reads the team,
// the advances and the pay (no attendance or records reach their phone).
const TABS = ["team", "presence", "advances", "records", "pay"] as const;
type Tab = (typeof TABS)[number];
const READ_TABS: readonly [Tab, ...Tab[]] = ["team", "advances", "pay"];
const EDITABLE =["name", "job", "phone", "housedOnFarm", "startedOn", "leftOn", "houseIds", "dailyWageCentimes", "cnssNumber"] as const;

function Staff(scope: Scope) {
  const t = useTranslations();
  const locale = useLocale();
  const db = localDb(scope);
  const records = useLiveQuery(() => db.records.where("entity").anyOf("farm", "house", "employee", "attendance", "advance", "labourRules", "payMonth", "payPayment", "staffRecord", "treasuryAccount").toArray(), [scope.userId, scope.organizationId]);
  const { open, opener, close } = useInline<string>(); // an employee's id, or "new"
  const [message, setMessage] = useState<string>();
  const search = useSearchParams();
  const teamId = useId();
  if (!can(scope, "money.read")) return <p>{t("Staff.forbidden")}</p>;
  const manage = can(scope, "workforce.manage"); // the accountant reads: no attendance or records reach their phone
  const keys = manage ? TABS : READ_TABS;
  const tab = pickTab(keys, search.get("tab"));
  if (!records) return null;

  const of = <T,>(entity: string) => records.filter((r) => r.entity === entity).map((r) => r.data as T);
  const farms = of<FarmDto>("farm");
  const houses = of<HouseDto>("house");
  const employees = of<EmployeeDto>("employee").sort((x, y) => Number(!!x.leftOn) - Number(!!y.leftOn) || x.name.localeCompare(y.name));
  if (farms.length === 0) return <p>{t("Farms.none")}</p>;

  const save = async (e: EmployeeDto, before: EmployeeDto | null) => {
    // An edit sends only what changed: an edit of other fields on another phone survives (ADR-003 §5).
    const changes = before && Object.fromEntries(EDITABLE.filter((k) => JSON.stringify(e[k] ?? null) !== JSON.stringify(before[k] ?? null)).map((k) => [k, e[k]]));
    if (changes && Object.keys(changes).length === 0) return close();
    const mutation = changes ? { type: W.updateEmployee, payload: { id: e.id, changes } } : { type: W.createEmployee, payload: e };
    try {
      await writeLocal(db, mutation, { entity: "employee", id: e.id, data: e });
      setMessage("Farms.saved");
      close();
    } catch {
      setMessage("Farms.saveFailed"); // QuotaExceededError: never pretend it was saved
    }
  };

  const editing = employees.find((e) => e.id === open) ?? null;
  return (
    <>
      <Tabs label={t("Staff.title")} current={tab} tabs={keys.map((k) => ({ key: k, label: t(`Staff.tabs.${k}`), href: { pathname: "/staff", query: { tab: k } } }))} />
      <SaveStatus message={message} />
      {tab === "team" && (
        <section aria-labelledby={teamId} className="flex flex-col gap-3">
          <div className={sectionHead}>
            <h2 id={teamId} className={sectionTitle}>{t("Staff.list")}</h2>
            {manage && <button type="button" aria-haspopup="dialog" {...opener("new")} className={primarySm}>{t("Staff.add")}</button>}
          </div>
          {farms.map((farm) => (
            <section key={farm.id} aria-label={farm.name} className="flex flex-col gap-3">
              {farms.length > 1 && <h3 className="font-semibold text-ink-2">{farm.name}</h3>}
              <ul className={`${rowTable.replace("gap-3", "gap-2")} lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2.5fr)_auto]`} aria-label={t("Staff.list")}>
                <li aria-hidden="true" className={rowHead}><span>{t("Staff.name")}</span><span>{t("Staff.job")}</span><span>{t("Staff.colDetail")}</span></li>
                {employees.filter((e) => e.farmId === farm.id).map((e) => (
                  <li key={e.id} className={row}>
                    <span className="flex items-baseline justify-between gap-3 lg:contents">
                      <b className="text-lg font-semibold">{e.name}</b>
                      <span className="text-ink-2">{t(`Staff.jobs.${e.job}`)}</span>
                    </span>
                    <span className="text-sm text-ink-2">
                      {[
                        e.houseIds.map((h) => houses.find((x) => x.id === h)?.name).filter(Boolean).join(", ") || t("Staff.wholeFarm"),
                        e.dailyWageCentimes && t("Staff.wagePerDay", { amount: formatMoney(BigInt(e.dailyWageCentimes)) }),
                        e.housedOnFarm && t("Staff.housed"),
                        e.leftOn ? t("Staff.leftOn", { date: formatDay(e.leftOn as FarmDay, locale) }) : e.userId ? t("Staff.usesApp") : t("Staff.noApp"),
                      ].filter(Boolean).join(" · ")}
                    </span>
                    {/* The name is in the accessible name, not in the visible label (§1.5). */}
                    {manage && <button type="button" aria-haspopup="dialog" aria-label={t("Staff.edit", { name: e.name })} {...opener(e.id)} className={`${secondarySm} self-start lg:self-center`}>{t("Staff.editShort")}</button>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}
      {manage && (
        <Sheet open={open !== undefined} onClose={close} title={editing ? t("Staff.edit", { name: editing.name }) : t("Staff.add")}>
          <EmployeeForm key={open} employee={editing} farms={farms} houses={houses} onSave={save} onCancel={close} />
        </Sheet>
      )}
      {tab === "presence" && <Attendance employees={employees} attendance={of<AttendanceDto>("attendance")} onSave={(a) => writeLocal(db, { type: W.setAttendance, payload: a }, { entity: "attendance", id: a.id, data: a }).then(() => setMessage("Farms.saved"), () => setMessage("Farms.saveFailed"))} />}
      {tab === "advances" && <Advances employees={employees} advances={of<AdvanceDto>("advance")} onSave={manage ? (a) => writeLocal(db, { type: W.recordAdvance, payload: a }, { entity: "advance", id: a.id, data: a }).then(() => setMessage("Farms.saved"), () => setMessage("Farms.saveFailed")) : undefined} />}
      {tab === "records" && <Records employees={employees} records={of<StaffRecordDto>("staffRecord")} onSave={(r) => writeLocal(db, { type: W.addStaffRecord, payload: r }, { entity: "staffRecord", id: r.id, data: r }).then(() => setMessage("Farms.saved"), () => setMessage("Farms.saveFailed"))} />}
      {tab === "pay" && <Pay scope={scope} farms={farms} employees={employees} attendance={of<AttendanceDto>("attendance")} advances={of<AdvanceDto>("advance")} rules={of<LabourRules>("labourRules")} months={of<PayMonthDto>("payMonth")} payments={of<PayPaymentDto>("payPayment")} accounts={of<TreasuryAccountDto>("treasuryAccount")} write={(type, entity, data) => writeLocal(db, { type, payload: data }, { entity, id: data.id, data }).then(() => setMessage("Farms.saved"), () => setMessage("Farms.saveFailed"))} />}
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

type FormProps = { employee: EmployeeDto | null; farms: FarmDto[]; houses: HouseDto[]; onSave: (e: EmployeeDto, before: EmployeeDto | null) => Promise<void>; onCancel: () => void };

function EmployeeForm({ employee, farms, houses, onSave, onCancel }: FormProps) {
  const t = useTranslations();
  const [farmId, setFarmId] = useState(employee?.farmId ?? farms[0].id);
  const { id: errorId, error, set: setError, field: bad } = useFieldError();

  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const wage = parseCentimes(get("wage"));
    if (wage === null) return setError("errors.INVALID_QUANTITY", ev.currentTarget, "wage");
    const leftOn = get("leftOn") || null;
    if (leftOn && leftOn < get("startedOn")) return setError("errors.LEFT_BEFORE_START", ev.currentTarget, "leftOn");
    setError(undefined);
    await onSave(
      {
        id: employee?.id ?? uuidv7(),
        farmId,
        name: get("name"),
        job: get("job") as EmployeeDto["job"],
        userId: employee?.userId ?? null,
        housedOnFarm: data.get("housed") === "on",
        startedOn: get("startedOn"),
        leftOn,
        houseIds: data.getAll("houses").map(String),
        phone: get("phone") || null,
        dailyWageCentimes: String(wage),
        cnssNumber: get("cnss") || null,
      },
      employee,
    );
  };

  const wage = employee?.dailyWageCentimes;
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={employee ? t("Staff.edit", { name: employee.name }) : t("Staff.add")}>
      {!employee && farms.length > 1 && (
        <div className="flex flex-col lg:col-span-full">
          <Field label={t("Staff.farm")}>
            {(id) => (
              <select id={id} value={farmId} onChange={(e) => setFarmId(e.target.value)} className={field}>
                {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            )}
          </Field>
        </div>
      )}
      <Field label={t("Staff.name")}>{(id) => <input id={id} name="name" required maxLength={120} defaultValue={employee?.name} autoFocus className={field} />}</Field>
      <Field label={t("Staff.job")}>
        {(id) => (
          <select id={id} name="job" defaultValue={employee?.job ?? "worker"} className={field}>
            {JOBS.map((j) => <option key={j} value={j}>{t(`Staff.jobs.${j}`)}</option>)}
          </select>
        )}
      </Field>
      <Field label={t("Staff.phone")}>{(id) => <input id={id} name="phone" type="tel" inputMode="tel" dir="ltr" maxLength={20} defaultValue={employee?.phone ?? ""} className={field} />}</Field>
      <p className="text-sm text-ink-2">{t("Staff.phoneHint")}</p>
      <Field label={t("Staff.wage")}>{(id) => <input id={id} name="wage" inputMode="decimal" dir="ltr" required {...bad("wage")} defaultValue={wage ? typedCentimes(BigInt(wage)) : ""} className={field} />}</Field>
      <Field label={t("Staff.startedOn")}>{(id) => <input id={id} name="startedOn" type="date" required defaultValue={employee?.startedOn ?? farmDayOf(new Date())} className={field} />}</Field>
      <Field label={t("Staff.cnss")}>{(id) => <input id={id} name="cnss" dir="ltr" maxLength={20} defaultValue={employee?.cnssNumber ?? ""} className={field} />}</Field>
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" name="housed" defaultChecked={employee?.housedOnFarm ?? false} className="size-5" />
        {t("Staff.housedLabel")}
      </label>
      <fieldset className="flex flex-col gap-1">
        <legend>{t("Staff.houses")}</legend>
        {houses.filter((h) => h.farmId === farmId).map((h) => (
          <label key={h.id} className="flex min-h-11 items-center gap-3">
            <input type="checkbox" name="houses" value={h.id} defaultChecked={employee?.houseIds.includes(h.id)} className="size-5" />
            {h.name}
          </label>
        ))}
      </fieldset>
      {employee && <Field label={t("Staff.leftOnLabel")}>{(id) => <input id={id} name="leftOn" type="date" defaultValue={employee.leftOn ?? ""} {...bad("leftOn")} className={field} />}</Field>}
      {error && <p id={errorId} role="alert" className={danger}>{t(error)}</p>}
      <div className={formActions}>
        <button type="submit" className={primary}>{t("Staff.save")}</button>
        <button type="button" onClick={onCancel} className={ghost}>{t("Receivables.cancel")}</button>
      </div>
    </form>
  );
}

const CELL: Record<AttendanceDto["status"], string> = { present: "bg-olive-soft text-olive", rest: "bg-line text-ink-2", leave: "bg-chick-soft text-ink", absent: "bg-brick-soft text-brick-fg" };

/** WF9 (W-Staff "Présence"): the month's grid, filled by check-ins and by the form below. */
function Attendance({ employees, attendance, onSave }: { employees: EmployeeDto[]; attendance: AttendanceDto[]; onSave: (a: AttendanceDto) => Promise<void> }) {
  const t = useTranslations();
  const today = farmDayOf(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const [status, setStatus] = useState<AttendanceDto["status"]>("present");
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const days = Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`).filter((d) => d <= today);
  const working = employees.filter((e) => e.startedOn <= `${month}-31` && (!e.leftOn || e.leftOn > `${month}-01`));
  if (working.length === 0) return <p className={empty}>{t("Staff.none")}</p>;

  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const employee = working.find((e) => e.id === data.get("employee"))!;
    const day = String(data.get("day"));
    await onSave({ id: attendanceId(employee.id, day), farmId: employee.farmId, employeeId: employee.id, day, status, arrivedAt: status === "present" ? String(data.get("arrivedAt") || "") || null : null, userId: employee.userId });
  };

  return (
    <section aria-label={t("Attendance.title")} className="flex flex-col gap-3">
      <h2 className={sectionTitle}>{t("Attendance.title")}</h2>
      <MonthSelect aria-label={t("Attendance.month")} value={month} from={addMonths(today.slice(0, 7), -HISTORY)} to={today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} className={`${field} lg:max-w-xs`} />
      {/* Wide screens: the whole month without scrolling, 31 days of 28 px beside the names. */}
      <div className="overflow-x-auto rounded-[18px] bg-card lg:pe-3">
        <table className="text-sm lg:w-full">
          <thead>
            <tr>
              <th scope="col" className="sticky start-0 bg-card px-3 py-2 text-start font-medium text-ink-2">{t("Staff.name")}</th>
              {days.map((d) => <th key={d} scope="col" className="px-1 py-2 font-medium text-ink-2 lg:px-0">{Number(d.slice(8))}</th>)}
            </tr>
          </thead>
          <tbody>
            {working.map((e) => (
              <tr key={e.id} className="border-t border-line">
                <th scope="row" className="sticky start-0 bg-card px-3 py-2 text-start font-semibold">{e.name}</th>
                {days.map((d) => {
                  const a = attendance.find((x) => x.employeeId === e.id && x.day === d);
                  return (
                    <td key={d} className="px-1 py-1 text-center lg:px-0">
                      {a ? <span title={a.arrivedAt ?? undefined} className={`inline-grid h-7 min-w-7 place-items-center rounded-md text-xs font-semibold ${CELL[a.status]}`}>{t(`Attendance.short.${a.status}`)}</span> : <span className="text-muted">·</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[13px] text-ink-2">{t("Attendance.legend")}</p>
      <form onSubmit={submit} className={`${card} lg:grid lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] lg:items-end lg:gap-x-4`} aria-label={t("Attendance.set")}>
        <Field label={t("Attendance.employee")}>
          {(id) => (
            <select id={id} name="employee" className={field}>
              {working.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          )}
        </Field>
        <Field label={t("Attendance.day")}>{(id) => <input id={id} name="day" type="date" required max={today} defaultValue={today} className={field} />}</Field>
        <Field label={t("Attendance.status")}>
          {(id) => (
            <select id={id} value={status} onChange={(e) => setStatus(e.target.value as AttendanceDto["status"])} className={field}>
              {ATTENDANCE.map((s) => <option key={s} value={s}>{t(`Attendance.statuses.${s}`)}</option>)}
            </select>
          )}
        </Field>
        {status === "present" && <Field label={t("Attendance.arrivedAtLabel")}>{(id) => <input id={id} name="arrivedAt" type="time" className={field} />}</Field>}
        <button type="submit" className={`${secondary} whitespace-nowrap`}>{t("Attendance.save")}</button>
      </form>
    </section>
  );
}

/** WF10 (W-Staff "Avance en cours"): advances still to be deducted, and a form to record one. */
function Advances({ employees, advances, onSave }: { employees: EmployeeDto[]; advances: AdvanceDto[]; onSave?: (a: AdvanceDto) => Promise<void> }) {
  const t = useTranslations();
  const locale = useLocale();
  const { id: errorId, error, set: setError, field: bad } = useFieldError();
  const { open, opener, close } = useInline<"add">();
  const today = farmDayOf(new Date());
  const active = employees.filter((e) => !e.leftOn);
  if (active.length === 0) return <p className={empty}>{t("Staff.none")}</p>;
  const pending = advances.filter((a) => a.deductMonth >= today.slice(0, 7)).sort((x, y) => x.day.localeCompare(y.day));
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? "";

  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const amount = parseCentimes(String(data.get("amount") ?? ""));
    if (amount === null || amount <= 0n) return setError("errors.INVALID_QUANTITY", ev.currentTarget, "amount");
    const day = String(data.get("day"));
    const deductMonth = String(data.get("deductMonth"));
    if (deductMonth < day.slice(0, 7)) return setError("errors.DEDUCT_BEFORE_ADVANCE", ev.currentTarget, "deductMonth");
    setError(undefined);
    const employee = active.find((e) => e.id === data.get("employee"))!;
    await onSave?.({ id: uuidv7(), farmId: employee.farmId, employeeId: employee.id, day, amountCentimes: String(amount), deductMonth, note: String(data.get("note") ?? "").trim() || null });
    close();
  };

  return (
    <section aria-label={t("Advances.title")} className="flex flex-col gap-3">
      <div className={sectionHead}>
        <h2 className={sectionTitle}>{t("Advances.title")}</h2>
        {onSave && <button type="button" aria-haspopup="dialog" {...opener("add")} className={primarySm}>{t("Advances.add")}</button>}
      </div>
      {pending.length > 0 ? (
        <ul aria-label={t("Advances.pending")} className={`${card} gap-0 py-1`}>
          {pending.map((a) => (
            <li key={a.id} className="border-t border-line py-2 first:border-t-0">
              {t("Advances.line", { name: name(a.employeeId), amount: formatMoney(BigInt(a.amountCentimes)), date: formatDay(a.day as FarmDay, locale), month: formatMonth(a.deductMonth, locale) })}
            </li>
          ))}
        </ul>
      ) : (
        <p className={empty}>{t("Advances.none")}</p>
      )}
      {onSave && (
        <Sheet open={open === "add"} onClose={close} title={t("Advances.add")}>
          <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t("Advances.add")}>
            <Field label={t("Attendance.employee")}>
              {(id) => (
                <select id={id} name="employee" className={field}>
                  {active.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              )}
            </Field>
            <Field label={t("Advances.amount")}>{(id) => <input id={id} name="amount" inputMode="decimal" dir="ltr" required {...bad("amount")} className={field} />}</Field>
            <Field label={t("Advances.day")}>{(id) => <input id={id} name="day" type="date" required max={today} defaultValue={today} className={field} />}</Field>
            <Field label={t("Advances.deductMonth")}>{(id) => <MonthSelect id={id} name="deductMonth" required defaultValue={today.slice(0, 7)} from={addMonths(today.slice(0, 7), -12)} to={addMonths(today.slice(0, 7), 12)} {...bad("deductMonth")} className={field} />}</Field>
            <Field label={t("Expenses.note")}>{(id) => <input id={id} name="note" maxLength={200} className={field} />}</Field>
            {error && <p id={errorId} role="alert" className={danger}>{t(error)}</p>}
            <div className={formActions}>
              <button type="submit" className={primary}>{t("Advances.save")}</button>
              <button type="button" onClick={close} className={ghost}>{t("Receivables.cancel")}</button>
            </div>
          </form>
        </Sheet>
      )}
    </section>
  );
}

/** WF13 (SCOPE §16): trainings and work accidents, the last ten, and a form. Never on a worker's phone. */
function Records({ employees, records, onSave }: { employees: EmployeeDto[]; records: StaffRecordDto[]; onSave: (r: StaffRecordDto) => Promise<void> }) {
  const t = useTranslations();
  const locale = useLocale();
  const [kind, setKind] = useState<StaffRecordDto["kind"]>("training");
  const { id: errorId, error, set: setError, field: bad } = useFieldError();
  const { open, opener, close } = useInline<"add">();
  const search = useSearchParams();
  const today = farmDayOf(new Date());
  if (employees.length === 0) return <p className={empty}>{t("Staff.none")}</p>;
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? "";
  const all = [...records].sort((x, y) => y.day.localeCompare(x.day) || y.id.localeCompare(x.id));
  const page = pageOf(search.get("page") ?? undefined, all.length, TABLE_PAGE);
  const last = all.slice((page - 1) * TABLE_PAGE, page * TABLE_PAGE);

  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const daysOff = get("daysOff") === "" ? null : Number(get("daysOff"));
    if (daysOff !== null && !(Number.isInteger(daysOff) && daysOff >= 0 && daysOff <= 365)) return setError("errors.INVALID_QUANTITY", ev.currentTarget, "daysOff");
    if (kind === "accident" && get("note") === "") return setError("errors.INVALID_INPUT", ev.currentTarget, "note"); // only spaces passes "required"
    setError(undefined);
    const employee = employees.find((e) => e.id === data.get("employee"))!;
    const base = { id: uuidv7(), farmId: employee.farmId, employeeId: employee.id, day: get("day"), kind };
    await onSave(kind === "training" ? { ...base, topic: get("topic") as StaffRecordDto["topic"], note: get("note") || null, daysOff: null } : { ...base, topic: null, note: get("note"), daysOff });
    close();
    setKind("training");
  };

  return (
    <section aria-label={t("Records.title")} className="flex flex-col gap-3">
      <div className={sectionHead}>
        <h2 className={sectionTitle}>{t("Records.title")}</h2>
        <button type="button" aria-haspopup="dialog" {...opener("add")} className={primarySm}>{t("Records.add")}</button>
      </div>
      <p className="text-[13px] text-ink-2">{t("Records.private")}</p>
      {last.length === 0 ? (
        <p className={empty}>{t("Records.none")}</p>
      ) : (
        <ul aria-label={t("Records.list")} className={`${card} gap-2`}>
          {last.map((r) => {
            const date = formatDay(r.day as FarmDay, locale);
            return (
              <li key={r.id}>
                {r.kind === "training" ? t("Records.training", { name: name(r.employeeId), topic: t(`Records.topics.${r.topic}`), date }) : t("Records.accident", { name: name(r.employeeId), date, note: r.note ?? "" })}
                {r.daysOff !== null && <span className="block text-sm text-ink-2">{t("Records.daysOffLine", { days: String(r.daysOff) })}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <Pager page={page} size={TABLE_PAGE} total={all.length} href={(n) => ({ pathname: "/staff", query: { tab: "records", page: n } })} />
      <Sheet open={open === "add"} onClose={close} title={t("Records.add")}>
        <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t("Records.add")}>
          <Field label={t("Records.kind")}>
            {(id) => (
              <select id={id} value={kind} onChange={(e) => setKind(e.target.value as StaffRecordDto["kind"])} className={field}>
                <option value="training">{t("Records.kinds.training")}</option>
                <option value="accident">{t("Records.kinds.accident")}</option>
              </select>
            )}
          </Field>
          <Field label={t("Attendance.employee")}>
            {(id) => (
              <select id={id} name="employee" className={field}>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            )}
          </Field>
          <Field label={t("Records.day")}>{(id) => <input id={id} name="day" type="date" required max={today} defaultValue={today} className={field} />}</Field>
          {kind === "training" ? (
            <>
              <Field label={t("Records.topic")}>
                {(id) => (
                  <select id={id} name="topic" className={field}>
                    {TRAINING_TOPICS.map((x) => <option key={x} value={x}>{t(`Records.topics.${x}`)}</option>)}
                  </select>
                )}
              </Field>
              <Field label={t("Expenses.note")}>{(id) => <input id={id} name="note" maxLength={500} className={field} />}</Field>
            </>
          ) : (
            <>
              <Field label={t("Records.what")}>{(id) => <textarea id={id} name="note" required maxLength={500} rows={3} {...bad("note")} className={field} />}</Field>
              <Field label={t("Records.daysOff")}>{(id) => <input id={id} name="daysOff" inputMode="numeric" dir="ltr" {...bad("daysOff")} className={field} />}</Field>
            </>
          )}
          {error && <p id={errorId} role="alert" className={danger}>{t(error)}</p>}
          <div className={formActions}>
            <button type="submit" className={primary}>{t("Records.save")}</button>
            <button type="button" onClick={close} className={ghost}>{t("Receivables.cancel")}</button>
          </div>
        </form>
      </Sheet>
    </section>
  );
}

/** "4,48" → 448 basis points; null when empty, undefined when not a percentage with at most 2 decimals. */
function parseBp(text: string): number | null | undefined {
  if (text.trim() === "") return null;
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : undefined;
}

type PayProps = {
  scope: Scope;
  farms: FarmDto[];
  employees: EmployeeDto[];
  attendance: AttendanceDto[];
  advances: AdvanceDto[];
  rules: LabourRules[];
  months: PayMonthDto[];
  payments: PayPaymentDto[];
  accounts: TreasuryAccountDto[]; // SPEC-finance §9 (T132): the cash boxes and bank accounts on the phone
  write: <T extends { id: string }>(type: string, entity: string, data: T) => Promise<void>;
};

/** WF11, WF12 (W-Staff "Paie"): the month's pay as computed now, or as the owner froze it. No figure built in (§2). */
function Pay({ scope, farms, employees, attendance, advances, rules, months, payments, accounts, write }: PayProps) {
  const t = useTranslations();
  const locale = useLocale();
  const today = farmDayOf(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const [farmId, setFarmId] = useState(farms[0].id);
  const { open: editingRules, opener, close } = useInline<"rules">();
  const inForce = rulesOn(rules, monthEnd(month));
  const frozen = months.find((p) => p.id === payMonthId(farmId, month));
  const working = employees.filter((e) => e.farmId === farmId && e.startedOn <= monthEnd(month) && (!e.leftOn || e.leftOn > `${month}-01`));
  const lines: PayLine[] =
    frozen?.lines ??
    working.map((e) =>
      payFor(month, { id: e.id, dailyWageCentimes: e.dailyWageCentimes ?? "0" }, attendance.filter((a) => a.employeeId === e.id), advances.filter((a) => a.employeeId === e.id), inForce),
    );
  const money = (c: string | null) => (c === null ? "—" : formatMoney(BigInt(c)));
  const cell = (c: string | null) => <bdi dir="ltr">{money(c)}</bdi>; // "DH" stays after its number in Arabic
  const sum = (pick: (l: PayLine) => string | null) => (lines.some((l) => pick(l) === null) ? null : String(lines.reduce((n, l) => n + BigInt(pick(l)!), 0n)));
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? "";
  const owner = can(scope, "workforce.validatePay");
  // A month not validated is computed from attendance, which never reaches the accountant's phone (SPEC-m5 §5).
  const computed = can(scope, "workforce.manage");

  return (
    <section aria-label={t("Pay.title")} className="flex flex-col gap-3">
      <h2 className={sectionTitle}>{t("Pay.title")}</h2>
      <div className="flex gap-2 lg:max-w-md">
        <MonthSelect aria-label={t("Attendance.month")} value={month} from={addMonths(today.slice(0, 7), -HISTORY)} to={today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} className={`${field} flex-1`} />
        {farms.length > 1 && (
          <select aria-label={t("Staff.farm")} value={farmId} onChange={(e) => setFarmId(e.target.value)} className={`${field} flex-1`}>
            {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </div>
      {frozen && <p className="font-medium">{t("Pay.validated", { date: formatDay(frozen.validatedOn as FarmDay, locale) })}</p>}
      {!frozen && !computed ? (
        <p className="text-ink-2">{t("Pay.notValidated")}</p>
      ) : (
        <div className={dataTableWrap}>
          <table className={dataTable} aria-label={t("Pay.table")}>
            <thead>
              <tr>
                <th scope="col">{t("Attendance.employee")}</th>
                <th scope="col" className={num}>{t("Pay.days")}</th>
                <th scope="col" className={num}>{t("Pay.gross")}</th>
                <th scope="col" className={num}>{t("Pay.contribution")}</th>
                <th scope="col" className={num}>{t("Pay.advances")}</th>
                <th scope="col" className={num}>{t("Pay.net")}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.employeeId}>
                  <th scope="row" className="font-semibold!">
                    {name(l.employeeId)}
                    {l.belowSmag && <span className="block text-xs font-medium text-brick-fg">{t("Pay.belowSmag")}</span>}
                  </th>
                  <td className={num}>{l.paidDays}</td>
                  <td className={num}>{cell(l.grossCentimes)}</td>
                  <td className={num}>{cell(l.employeeContributionCentimes)}</td>
                  <td className={num}>
                    {cell(l.advancesCentimes)}
                    {BigInt(l.advancesOwedCentimes ?? 0) > 0n && <span className="block text-xs font-medium text-brick-fg">{t("Pay.advancesOwed", { amount: money(l.advancesOwedCentimes!) })}</span>}
                  </td>
                  <td className={`${num} font-semibold`}>{cell(l.netCentimes)}</td>
                </tr>
              ))}
              <tr className="bg-shell font-semibold">
                <th scope="row" className="font-semibold!">{t("Pay.total")}</th>
                <td />
                <td className={num}>{cell(sum((l) => l.grossCentimes))}</td>
                <td className={num}>{cell(sum((l) => l.employeeContributionCentimes))}</td>
                <td className={num}>{cell(sum((l) => l.advancesCentimes))}</td>
                <td className={num}>{cell(sum((l) => l.netCentimes))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {!frozen && !computed ? null : inForce ? (
        <p className="text-[13px] text-ink-2">{t("Pay.rulesInForce", { date: formatDay(inForce.validFrom as FarmDay, locale), source: inForce.source, employer: money(sum((l) => l.employerContributionCentimes)) })}</p>
      ) : (
        <p role="note" className="rounded-2xl bg-chick-soft p-3 text-[13px]">{t("Pay.rulesMissing")}</p>
      )}
      {owner && !frozen && lines.length > 0 && (
        <button
          type="button"
          onClick={() => write(W.validatePay, "payMonth", { id: payMonthId(farmId, month), farmId, month, lines, rulesId: inForce?.id ?? null, validatedOn: today, validatedBy: scope.userId } satisfies PayMonthDto)}
          className={`${primary} lg:self-start`}
        >
          {t("Pay.validate", { month: formatMonth(month, locale) })}
        </button>
      )}
      {owner && frozen && <WagesPaid farmId={farmId} month={month} net={sum((l) => (BigInt(l.netCentimes) > 0n ? l.netCentimes : "0")) ?? "0"} paid={payments.find((p) => p.id === payPaymentId(farmId, month))} today={today} accounts={accounts} write={write} />}
      {owner && (
        <>
          <button type="button" aria-haspopup="dialog" {...opener("rules")} className={secondarySm}>{t("Pay.enterRules")}</button>
          <Sheet open={editingRules === "rules"} onClose={close} title={t("Pay.enterRules")}>
            <RulesForm onCancel={close} onSave={(r) => write(W.saveLabourRules, "labourRules", r).then(close)} />
          </Sheet>
        </>
      )}
    </section>
  );
}

/** WF12 follow-up: the validated month's wages paid out once, from the cash box or the bank (finance: D 4432 / C 5161 or 5141). */
function WagesPaid({ farmId, month, net, paid, today, accounts, write }: { farmId: string; month: string; net: string; paid?: PayPaymentDto; today: string; accounts: TreasuryAccountDto[]; write: PayProps["write"] }) {
  const t = useTranslations();
  const locale = useLocale();
  const [from, setFrom] = useState<PayPaymentDto["paidFrom"]>(PAY_FROM[0]);
  if (paid) return <p className="font-medium">{t("Pay.paid", { amount: formatMoney(BigInt(paid.netCentimes)), date: formatDay(paid.day as FarmDay, locale), from: t(`Pay.from.${paid.paidFrom}`) })}</p>;
  if (net === "0") return null;
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const p: PayPaymentDto = { id: payPaymentId(farmId, month), farmId, month, day: String(data.get("day") || today), paidFrom: from, netCentimes: net, treasuryId: String(data.get("treasuryId") ?? "") || null };
    void write(W.payWages, "payPayment", p);
  };
  return (
    <form onSubmit={submit} aria-label={t("Pay.pay", { amount: formatMoney(BigInt(net)) })} className={`${card} gap-3 ${fields2}`}>
      <Field label={t("Pay.payFrom")}>
        {(id) => (
          <select id={id} name="from" value={from} onChange={(e) => setFrom(e.target.value as typeof from)} className={field}>
            {PAY_FROM.map((f) => <option key={f} value={f}>{t(`Pay.from.${f}`)}</option>)}
          </select>
        )}
      </Field>
      <TreasuryChoice accounts={accounts} kind={treasuryKindOfMethod(from)} />
      <Field label={t("Pay.payDay")}>{(id) => <input id={id} name="day" type="date" defaultValue={today} min={`${month}-01`} max={today} required className={field} />}</Field>
      <button type="submit" className={`${primary} lg:col-span-full lg:justify-self-start`}>{t("Pay.pay", { amount: formatMoney(BigInt(net)) })}</button>
    </form>
  );
}

/** §2, MQ2: the owner types the figures their source gives, and names the source. Empty fields stay unknown. */
function RulesForm({ onSave, onCancel }: { onSave: (r: LabourRules) => Promise<void>; onCancel: () => void }) {
  const t = useTranslations();
  const { id: errorId, error, set: setError } = useFieldError();
  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const dh = (k: string) => (get(k) === "" ? null : (parseCentimes(get(k)) ?? undefined));
    const [smag, cap] = [dh("smag"), dh("cap")];
    const rates = ["employeeCapped", "employeeUncapped", "employerCapped", "employerUncapped"].map((k) => parseBp(get(k)));
    if (smag === undefined || cap === undefined || rates.some((r) => r === undefined || (r !== null && r > 10_000))) return setError("errors.INVALID_QUANTITY");
    setError(undefined);
    const [ec, eu, rc, ru] = rates as (number | null)[];
    await onSave({ id: uuidv7(), validFrom: get("validFrom"), source: get("source"), smagDailyCentimes: smag === null ? null : String(smag), employeeCappedBp: ec, employeeUncappedBp: eu, employerCappedBp: rc, employerUncappedBp: ru, monthlyCapCentimes: cap === null ? null : String(cap) });
  };
  const pctField = (name: string, label: string) => <Field label={label}>{(id) => <input id={id} name={name} inputMode="decimal" dir="ltr" className={field} />}</Field>;
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t("Pay.enterRules")}>
      <p className="text-sm text-ink-2">{t("Pay.rulesHint")}</p>
      <Field label={t("Pay.source")}>{(id) => <input id={id} name="source" required minLength={3} maxLength={300} autoFocus className={field} />}</Field>
      <Field label={t("Pay.validFrom")}>{(id) => <input id={id} name="validFrom" type="date" required className={field} />}</Field>
      <Field label={t("Pay.smag")}>{(id) => <input id={id} name="smag" inputMode="decimal" dir="ltr" className={field} />}</Field>
      {pctField("employeeCapped", t("Pay.employeeCapped"))}
      {pctField("employeeUncapped", t("Pay.employeeUncapped"))}
      {pctField("employerCapped", t("Pay.employerCapped"))}
      {pctField("employerUncapped", t("Pay.employerUncapped"))}
      <Field label={t("Pay.cap")}>{(id) => <input id={id} name="cap" inputMode="decimal" dir="ltr" className={field} />}</Field>
      {error && <p id={errorId} role="alert" className={danger}>{t(error)}</p>}
      <div className={formActions}>
        <button type="submit" className={primary}>{t("Pay.saveRules")}</button>
        <button type="button" onClick={onCancel} className={ghost}>{t("Receivables.cancel")}</button>
      </div>
    </form>
  );
}
