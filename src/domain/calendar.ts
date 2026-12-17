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

export function businessDate(instant: Date, timeZone: string, cutoff = "04:00"): string {
  const { date, time } = localDateTime(instant, timeZone);
  return time < cutoff ? addDays(date, -1) : date;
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
