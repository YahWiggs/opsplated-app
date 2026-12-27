import { addDays } from "./sales/sales";

/**
 * Business-date helpers. A restaurant's business day ends at its cutoff
 * (e.g. 04:00), so a sale at 1:30 AM belongs to the previous date.
 */

export function localDateTime(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

export const DEFAULT_CUTOFF = "04:00";

/** A cutoff is the morning after the business date, so it has to be before noon. */
export const isMorningCutoff = (cutoff: string) => cutoff < "12:00";

/**
 * The cutoff to use for a saved setting. An afternoon or evening time is a store's closing time,
 * not a cutoff: taken literally, it would file nearly the whole day under the day before.
 */
export function effectiveCutoff(cutoff: string): string {
  return isMorningCutoff(cutoff) ? cutoff : DEFAULT_CUTOFF;
}

export function businessDate(instant: Date, timeZone: string, cutoff = DEFAULT_CUTOFF): string {
  const { date, time } = localDateTime(instant, timeZone);
  return time < effectiveCutoff(cutoff) ? addDays(date, -1) : date;
}

/** 0 = Sunday … 6 = Saturday, computed on the calendar date (DST-safe). */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function startOfWeek(date: string, weekStart: number): string {
  const diff = (dayOfWeek(date) - weekStart + 7) % 7;
  return addDays(date, -diff);
}

export interface WeekBucket {
  start: string;
  end: string;
}

/** The `count` most recent weeks ending with the week containing `today`, oldest first. */
export function recentWeeks(today: string, weekStart: number, count: number): WeekBucket[] {
  const current = startOfWeek(today, weekStart);
  const weeks: WeekBucket[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const start = addDays(current, -7 * i);
    weeks.push({ start, end: addDays(start, 6) });
  }
  return weeks;
}

/** The UTC instant of a local wall-clock time in a time zone (DST-safe; gaps resolve forward). */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wallAsUtc = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wallAsUtc;
  for (let i = 0; i < 3; i++) {
    const local = localDateTime(new Date(guess), timeZone);
    const [ly, lm, ld] = local.date.split("-").map(Number);
    const [lh, lmin] = local.time.split(":").map(Number);
    const offset = Date.UTC(ly, lm - 1, ld, lh, lmin) - guess;
    const next = wallAsUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** When a business date starts and ends (end is exclusive), given the location's cutoff. */
export function businessDayBounds(date: string, timeZone: string, cutoff = DEFAULT_CUTOFF) {
  const time = effectiveCutoff(cutoff);
  return {
    start: zonedTimeToUtc(date, time, timeZone),
    end: zonedTimeToUtc(addDays(date, 1), time, timeZone),
  };
}

/**
 * The instant a count "as of close of business date" represents: one millisecond before
 * the next business day starts, so it includes every receipt dated that day.
 */
export function closeOfBusiness(date: string, timeZone: string, cutoff = DEFAULT_CUTOFF): Date {
  return new Date(businessDayBounds(date, timeZone, cutoff).end.getTime() - 1);
}

/** Receipts are placed at the start of their business date, before that day's close count. */
export function receiptInstant(date: string, timeZone: string, cutoff = DEFAULT_CUTOFF): Date {
  return businessDayBounds(date, timeZone, cutoff).start;
}
