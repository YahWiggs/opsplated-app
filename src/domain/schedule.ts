import { D, Decimal, sum, ZERO } from "./money";
import { availabilityConflict, clockLabel, minutes, shiftHours, type Availability } from "./ops";

/**
 * Schedule math: who works when, what it costs, and what's wrong with it.
 * Pure functions, safe on the client. Times are local HH:MM; an end at or before
 * the start means the shift ends after midnight and counts on the day it starts.
 */

export interface ShiftLike {
  id: string;
  employeeName: string | null;
  position: string | null;
  shiftDate: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
}

export interface StaffLike {
  name: string;
  hourlyRate: string | null;
  /** What a salaried person costs each week, whatever their hours. Null for hourly staff. */
  weeklySalary: string | null;
  hireDate: string | null;
  jobs: { position: string; rate: string | null }[];
  minHoursWeek: string | null;
  maxHoursWeek: string | null;
  maxDaysWeek: number | null;
}

export interface TimeOffLike {
  employeeName: string;
  startDate: string | null;
  endDate: string | null;
  fromTime: string | null;
  toTime: string | null;
  status: string;
}

export const DEFAULT_POSITIONS = [
  { name: "Cashier", color: "#2f6fd6" },
  { name: "Line", color: "#d9822b" },
  { name: "Prep", color: "#2f9e5b" },
  { name: "Baker", color: "#8a5cd6" },
  { name: "Dish", color: "#5b7083" },
  { name: "Shift lead", color: "#c23b6b" },
  { name: "Manager", color: "#16233f" },
];

export const DEFAULT_PRESETS = [
  { label: "Open", start: "06:00", end: "14:00", breakMinutes: 30, position: null },
  { label: "Mid", start: "10:00", end: "16:00", breakMinutes: 0, position: null },
  { label: "Close", start: "15:00", end: "22:00", breakMinutes: 30, position: null },
];

export const DAY_NOTE_LABEL: Record<string, { label: string; icon: string; tone: string }> = {
  note: { label: "Note", icon: "📝", tone: "" },
  alert: { label: "Alert", icon: "⚠️", tone: "bad" },
  catering: { label: "Catering", icon: "🥪", tone: "warn" },
  event: { label: "Event", icon: "🎉", tone: "info" },
  delivery: { label: "Delivery / truck", icon: "🚚", tone: "" },
  holiday: { label: "Holiday", icon: "🎄", tone: "ok" },
  blackout: { label: "No time off", icon: "⛔", tone: "bad" },
};

const key = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function sameName(a: string | null | undefined, b: string | null | undefined) {
  return !!a && !!b && key(a) === key(b);
}

/** Hourly rate for a person working a position: the position's own rate, else their base rate. Null when unknown. */
export function rateFor(staff: StaffLike | undefined, position: string | null): Decimal | null {
  if (!staff) return null;
  const job = position ? staff.jobs.find((j) => key(j.position) === key(position)) : undefined;
  const r = job?.rate ?? staff.hourlyRate;
  return r === null || r === undefined || r === "" ? null : D(r);
}

/** A salary as a weekly amount, or null for someone paid by the hour. */
export function weeklySalary(amount: Decimal.Value | null, period: "year" | "week"): Decimal | null {
  if (amount === null) return null;
  return period === "week" ? D(amount) : D(amount).div(52);
}

/** Salaried staff with no shifts in a week that has a schedule. They still get paid that week. */
function unscheduledSalaries(assigned: ShiftLike[], staff: StaffLike[]) {
  const last = assigned.reduce((m, s) => (s.shiftDate > m ? s.shiftDate : m), "");
  if (!last) return [];
  const working = new Set(assigned.map((s) => key(s.employeeName)));
  return staff.filter((p) => p.weeklySalary !== null && !working.has(key(p.name)) && (!p.hireDate || p.hireDate <= last));
}

/** Start and end as minutes from the start of the shift's day; the end can pass 24:00. */
export function span(start: string, end: string): [number, number] {
  const s = minutes(start);
  let e = minutes(end);
  if (e <= s) e += 24 * 60;
  return [s, e];
}

export function overlaps(a: { startTime: string; endTime: string }, b: { startTime: string; endTime: string }) {
  const [as, ae] = span(a.startTime, a.endTime);
  const [bs, be] = span(b.startTime, b.endTime);
  return as < be && bs < ae;
}

/** Overtime pay as a multiple of the regular rate. */
export const OVERTIME_RATE = 1.5;

/** The multiple a location pays, given its "No overtime rate" setting. */
export const overtimeRateFor = (noOvertimeRate: boolean) => (noOvertimeRate ? 1 : OVERTIME_RATE);

/** Staff with every pay rate raised by the employer's payroll taxes, so anything costed from them includes the taxes. */
export function withPayrollTax<T extends StaffLike>(staff: T[], payrollTaxPercent: Decimal.Value): T[] {
  const factor = D(payrollTaxPercent).div(100).plus(1);
  if (factor.eq(1)) return staff;
  const up = (rate: string | null) => (rate === null || rate === "" ? rate : D(rate).times(factor).toString());
  return staff.map((s) => ({ ...s, hourlyRate: up(s.hourlyRate), weeklySalary: up(s.weeklySalary), jobs: s.jobs.map((j) => ({ ...j, rate: up(j.rate) })) }));
}

export interface PersonWeek {
  name: string;
  hours: Decimal;
  regularHours: Decimal;
  overtimeHours: Decimal;
  /** Wages including overtime, or their weekly salary. Null when a shift has no known rate. */
  cost: Decimal | null;
  days: number;
  missingRate: boolean;
}

/**
 * Hours and wages per person for one week. Overtime starts once the week's hours pass
 * `overtimeAfter`, counted in shift order, and is paid at `overtimeRate` times that shift's rate.
 * Salaried staff cost their weekly salary whatever their hours.
 */
export function weekByPerson(shifts: ShiftLike[], staff: StaffLike[], overtimeAfter: Decimal.Value = 40, overtimeRate: Decimal.Value = OVERTIME_RATE): Map<string, PersonWeek> {
  const out = new Map<string, PersonWeek>();
  const limit = D(overtimeAfter);
  const sorted = [...shifts].filter((s) => s.employeeName).sort((a, b) => (a.shiftDate + a.startTime < b.shiftDate + b.startTime ? -1 : 1));
  const days = new Map<string, Set<string>>();
  for (const s of sorted) {
    const k = key(s.employeeName);
    const person = staff.find((p) => key(p.name) === k);
    let w = out.get(k);
    if (!w) {
      w = { name: s.employeeName!, hours: ZERO, regularHours: ZERO, overtimeHours: ZERO, cost: ZERO, days: 0, missingRate: false };
      out.set(k, w);
      days.set(k, new Set());
    }
    days.get(k)!.add(s.shiftDate);
    const h = shiftHours(s.startTime, s.endTime, s.breakMinutes);
    const regularLeft = Decimal.max(limit.minus(w.regularHours), ZERO);
    const reg = Decimal.min(h, regularLeft);
    const ot = h.minus(reg);
    w.hours = w.hours.plus(h);
    w.regularHours = w.regularHours.plus(reg);
    w.overtimeHours = w.overtimeHours.plus(ot);
    const rate = rateFor(person, s.position);
    if (person && person.weeklySalary !== null) {
      w.cost = D(person.weeklySalary);
    } else if (rate === null) {
      w.missingRate = true;
      w.cost = null;
    } else if (w.cost !== null) {
      w.cost = w.cost.plus(reg.times(rate)).plus(ot.times(rate).times(overtimeRate));
    }
    w.days = days.get(k)!.size;
  }
  for (const p of unscheduledSalaries(sorted, staff)) {
    out.set(key(p.name), { name: p.name, hours: ZERO, regularHours: ZERO, overtimeHours: ZERO, cost: D(p.weeklySalary!), days: 0, missingRate: false });
  }
  return out;
}

/**
 * Wages for one day's shifts, using each person's week so overtime lands on the right day. A
 * salary is shared across that person's shifts by hours, or evenly across the scheduled days
 * when they have no hours. Pass a whole week, because salaries are weekly.
 */
export function costByDay(shifts: ShiftLike[], staff: StaffLike[], overtimeAfter: Decimal.Value = 40, overtimeRate: Decimal.Value = OVERTIME_RATE): Map<string, { cost: Decimal; missing: number }> {
  const out = new Map<string, { cost: Decimal; missing: number }>();
  const limit = D(overtimeAfter);
  const used = new Map<string, Decimal>();
  const sorted = [...shifts].filter((s) => s.employeeName).sort((a, b) => (a.shiftDate + a.startTime < b.shiftDate + b.startTime ? -1 : 1));
  const weekHours = new Map<string, Decimal>();
  const weekShifts = new Map<string, number>();
  for (const s of sorted) {
    const k = key(s.employeeName);
    weekHours.set(k, (weekHours.get(k) ?? ZERO).plus(shiftHours(s.startTime, s.endTime, s.breakMinutes)));
    weekShifts.set(k, (weekShifts.get(k) ?? 0) + 1);
  }
  for (const s of sorted) {
    const k = key(s.employeeName);
    const d = out.get(s.shiftDate) ?? { cost: ZERO, missing: 0 };
    const h = shiftHours(s.startTime, s.endTime, s.breakMinutes);
    const before = used.get(k) ?? ZERO;
    const reg = Decimal.min(h, Decimal.max(limit.minus(before), ZERO));
    used.set(k, before.plus(reg));
    const person = staff.find((p) => key(p.name) === k);
    const rate = rateFor(person, s.position);
    if (person && person.weeklySalary !== null) {
      const total = weekHours.get(k)!;
      d.cost = d.cost.plus(total.gt(0) ? D(person.weeklySalary).times(h).div(total) : D(person.weeklySalary).div(weekShifts.get(k)!));
    } else if (rate === null) d.missing += 1;
    else d.cost = d.cost.plus(reg.times(rate)).plus(h.minus(reg).times(rate).times(overtimeRate));
    out.set(s.shiftDate, d);
  }
  const idle = sum(unscheduledSalaries(sorted, staff).map((p) => p.weeklySalary!));
  if (idle.gt(0)) for (const d of out.values()) d.cost = d.cost.plus(idle.div(out.size));
  return out;
}

/** Whether a time-off request covers a date (and, for part-day requests, overlaps the shift). */
export function timeOffHits(t: TimeOffLike, date: string, shift?: { startTime: string; endTime: string }) {
  if (!t.startDate) return false;
  const end = t.endDate ?? t.startDate;
  if (date < t.startDate || date > end) return false;
  if (!t.fromTime || !t.toTime || !shift) return true;
  return overlaps({ startTime: t.fromTime, endTime: t.toTime }, shift);
}

export interface ShiftWarning {
  tone: "bad" | "warn";
  text: string;
}

/** What's wrong with one shift itself: overlaps, time off, availability. Weekly limits are in personWarnings. */
export function shiftWarnings(
  shift: ShiftLike,
  ctx: {
    weekShifts: ShiftLike[];
    staff: StaffLike[];
    availability: (Availability & { employeeName: string })[];
    timeOff: TimeOffLike[];
    weekday: number;
    overtimeAfter?: Decimal.Value;
  },
): ShiftWarning[] {
  const out: ShiftWarning[] = [];
  if (!shift.employeeName) return out;
  const name = shift.employeeName;
  const mine = ctx.weekShifts.filter((s) => sameName(s.employeeName, name));
  if (mine.some((s) => s.id !== shift.id && s.shiftDate === shift.shiftDate && overlaps(s, shift))) out.push({ tone: "bad", text: "Overlaps another shift" });
  for (const t of ctx.timeOff) {
    if (!sameName(t.employeeName, name) || !timeOffHits(t, shift.shiftDate, shift)) continue;
    if (t.status === "approved") out.push({ tone: "bad", text: "Approved time off" });
    else if (t.status === "pending") out.push({ tone: "warn", text: "Asked for this day off" });
  }
  const avail = ctx.availability.find((a) => sameName(a.employeeName, name) && a.weekday === ctx.weekday);
  const conflict = availabilityConflict(avail, shift.startTime, shift.endTime);
  if (conflict) out.push({ tone: "warn", text: conflict[0].toUpperCase() + conflict.slice(1) });
  return out;
}

/** Week-level problems for one person: over their max hours or days, under their minimum, overtime. */
export function personWarnings(name: string, weekShifts: ShiftLike[], staff: StaffLike[], overtimeAfter: Decimal.Value = 40): ShiftWarning[] {
  const out: ShiftWarning[] = [];
  const person = staff.find((p) => sameName(p.name, name));
  const week = weekByPerson(weekShifts.filter((s) => sameName(s.employeeName, name)), staff, overtimeAfter).get(key(name));
  if (!week) return out;
  if (person?.maxHoursWeek && week.hours.gt(person.maxHoursWeek)) out.push({ tone: "bad", text: `Over their ${Number(person.maxHoursWeek)} h max` });
  if (person?.minHoursWeek && week.hours.lt(person.minHoursWeek)) out.push({ tone: "warn", text: `Under their ${Number(person.minHoursWeek)} h minimum` });
  if (week.overtimeHours.gt(0)) out.push({ tone: "warn", text: `${week.overtimeHours.toDecimalPlaces(2).toString()} h overtime` });
  if (person?.maxDaysWeek && week.days > person.maxDaysWeek) out.push({ tone: "warn", text: `${week.days} days, max ${person.maxDaysWeek}` });
  return out;
}

/** Headcount on the floor for each slot of a day, e.g. every 30 minutes from `from` to `to`. */
export function coverage(shifts: { startTime: string; endTime: string; position?: string | null }[], from: string, to: string, step = 30) {
  const [a, b] = span(from, to);
  const slots: { at: number; label: string; count: number }[] = [];
  for (let m = a; m < b; m += step) {
    const count = shifts.filter((s) => {
      const [s0, s1] = span(s.startTime, s.endTime);
      return s0 <= m && m < s1;
    }).length;
    const hh = Math.floor(m / 60) % 24;
    const mm = m % 60;
    slots.push({ at: m, label: clockLabel(`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`), count });
  }
  return slots;
}

/** Labor as a percent of sales, or null without sales. */
export function laborPct(cost: Decimal.Value | null, sales: Decimal.Value | null): Decimal | null {
  if (cost === null || sales === null || D(sales).lte(0)) return null;
  return D(cost).div(sales).times(100);
}

/** Total paid hours for a list of shifts. */
export function totalHours(shifts: { startTime: string; endTime: string; breakMinutes: number }[]): Decimal {
  return sum(shifts.map((s) => shiftHours(s.startTime, s.endTime, s.breakMinutes)));
}

/** "6a–2p", "10:30a–4p". */
export function shortRange(start: string, end: string) {
  const f = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    const hr = h % 12 === 0 ? 12 : h % 12;
    return `${hr}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`;
  };
  return `${f(start)}–${f(end)}`;
}
