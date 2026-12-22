import { businessDate, localDateTime, zonedTimeToUtc } from "./calendar";
import { D, Decimal, sum, ZERO } from "./money";
import { shiftHours } from "./ops";
import { addDays } from "./sales/sales";
import { span } from "./schedule";

/**
 * Time clock math: which schedule day a clock-in belongs to, and how the hours worked compare to
 * the hours scheduled. Hours only, never pay. Pure functions.
 */

/** Clocking in or out within this many minutes of the shift isn't pointed out. */
export const GRACE_MINUTES = 5;
/** Someone still on the clock after this long forgot to clock out. */
export const MISSED_AFTER_HOURS = 16;
/** A clock-in this long before a shift still counts as that shift. */
const EARLY_HOURS = 4;

const HOUR = 3_600_000;
const MINUTE = 60_000;

export interface ClockShift {
  shiftDate: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
}

export interface ClockEntry {
  clockIn: Date;
  clockOut: Date | null;
  breakMinutes: number;
}

export const wholeMinute = (d: Date) => new Date(Math.floor(d.getTime() / MINUTE) * MINUTE);

/** When a shift really starts and ends. An end at or before the start is after midnight. */
export function shiftInstants(s: ClockShift, timeZone: string): { start: Date; end: Date } {
  const [, end] = span(s.startTime, s.endTime);
  return { start: zonedTimeToUtc(s.shiftDate, s.startTime, timeZone), end: zonedTimeToUtc(end >= 24 * 60 ? addDays(s.shiftDate, 1) : s.shiftDate, s.endTime, timeZone) };
}

/**
 * The schedule day a clock-in counts toward: the shift it falls in or comes just before, otherwise
 * the business date. Without the shift, a baker in at 3:55 for a 4:00 start would land on yesterday.
 */
export function workDateFor(clockIn: Date, shifts: ClockShift[], timeZone: string, cutoff: string): string {
  const at = clockIn.getTime();
  const near = shifts
    .map((s) => ({ date: s.shiftDate, start: shiftInstants(s, timeZone).start.getTime(), end: shiftInstants(s, timeZone).end.getTime() }))
    .sort((a, b) => a.start - b.start);
  const hit = near.find((s) => s.start <= at && at < s.end) ?? near.find((s) => s.start > at && s.start - at <= EARLY_HOURS * HOUR);
  return hit?.date ?? businessDate(clockIn, timeZone, cutoff);
}

export function missedClockOut(e: ClockEntry, now: Date): boolean {
  return !e.clockOut && now.getTime() - e.clockIn.getTime() >= MISSED_AFTER_HOURS * HOUR;
}

/** Hours worked, up to now for someone on the clock. A missed clock-out counts as nothing until it's fixed. */
export function entryHours(e: ClockEntry, now: Date): Decimal {
  if (missedClockOut(e, now)) return ZERO;
  const worked = ((e.clockOut ?? now).getTime() - e.clockIn.getTime()) / MINUTE;
  return D(Math.max(Math.floor(worked) - e.breakMinutes, 0)).div(60);
}

export interface ClockFlag {
  tone: "bad" | "warn";
  text: string;
}

export interface DayComparison {
  scheduled: Decimal;
  worked: Decimal;
  /** Worked minus scheduled. Null while the day is still going, or when it can't be known yet. */
  difference: Decimal | null;
  onClock: boolean;
  /** A clock-out is missing, so a manager has to add it. */
  needsFix: boolean;
  flags: ClockFlag[];
}

export function minutesLabel(n: number): string {
  const h = Math.floor(n / 60);
  const m = n % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** One person's day: their shifts against their clock-ins. `since` is when the store turned the clock on. */
export function compareDay(shifts: ClockShift[], entries: ClockEntry[], now: Date, timeZone: string, since: Date | null): DayComparison {
  const planned = shifts.map((s) => shiftInstants(s, timeZone)).sort((a, b) => a.start.getTime() - b.start.getTime());
  const worked = [...entries].sort((a, b) => a.clockIn.getTime() - b.clockIn.getTime());
  const needsFix = worked.some((e) => missedClockOut(e, now));
  const onClock = worked.some((e) => !e.clockOut && !missedClockOut(e, now));
  const scheduledHours = sum(shifts.map((s) => shiftHours(s.startTime, s.endTime, s.breakMinutes)));
  const workedHours = sum(worked.map((e) => entryHours(e, now)));
  const lastEnd = planned.length ? Math.max(...planned.map((p) => p.end.getTime())) : null;
  const over = lastEnd === null || lastEnd <= now.getTime();
  const beforeClock = worked.length === 0 && planned.length > 0 && (!since || planned[0].start < since);

  const flags: ClockFlag[] = [];
  const off = (at: Date, plan: number) => Math.round((at.getTime() - plan) / MINUTE);
  if (planned.length && !worked.length) {
    if (!beforeClock && now.getTime() > planned[0].start.getTime() + GRACE_MINUTES * MINUTE) flags.push(over ? { tone: "bad", text: "No clock-in" } : { tone: "warn", text: "Not in yet" });
  } else if (worked.length && !planned.length) {
    flags.push({ tone: "warn", text: "Not scheduled" });
  } else if (worked.length) {
    const inOff = off(worked[0].clockIn, planned[0].start.getTime());
    if (Math.abs(inOff) > GRACE_MINUTES) flags.push({ tone: "warn", text: `In ${minutesLabel(Math.abs(inOff))} ${inOff > 0 ? "late" : "early"}` });
    const lastOut = worked[worked.length - 1].clockOut;
    if (lastOut && !onClock && over) {
      const outOff = off(lastOut, lastEnd!);
      if (Math.abs(outOff) > GRACE_MINUTES) flags.push({ tone: "warn", text: `Out ${minutesLabel(Math.abs(outOff))} ${outOff > 0 ? "late" : "early"}` });
    }
  }
  if (needsFix) flags.push({ tone: "bad", text: "No clock-out" });

  return {
    scheduled: scheduledHours,
    worked: workedHours,
    difference: needsFix || onClock || !over || beforeClock || (!planned.length && !worked.length) ? null : workedHours.minus(scheduledHours),
    onClock,
    needsFix,
    flags,
  };
}

/** Turn a manager's typed date and times into instants. An out time at or before the in time is the next day. */
export function typedTimes(date: string, inTime: string, outTime: string | null, timeZone: string): { clockIn: Date; clockOut: Date | null } {
  const clockIn = zonedTimeToUtc(date, inTime, timeZone);
  if (!outTime) return { clockIn, clockOut: null };
  return { clockIn, clockOut: zonedTimeToUtc(outTime <= inTime ? addDays(date, 1) : date, outTime, timeZone) };
}

export const localTime = (d: Date, timeZone: string) => localDateTime(d, timeZone).time;
