import { dayOfWeek } from "./calendar";
import { addDays } from "./sales/sales";

/** Store hours and closed days. Pure data and date math, safe on the client. */

export interface DayHours {
  /** Local HH:MM, or both null when the day is open but its times aren't set. A close before the open is after midnight. */
  open: string | null;
  close: string | null;
}

/** Sunday to Saturday. Null is closed that weekday. */
export type WeekHours = (DayHours | null)[];

export interface ClosedDate {
  date: string;
  name: string;
}

export interface ClosureSettings {
  /** Null until a manager sets the store's hours, which counts as open every day. */
  storeHours: WeekHours | null;
  /** Keys from HOLIDAYS, closed every year. */
  closedHolidays: string[];
  /** One-off closed days. */
  closedDates: ClosedDate[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const fixed = (month: number, day: number) => (year: number) => `${year}-${pad(month)}-${pad(day)}`;
/** The nth weekday of a month. */
const nth = (month: number, weekday: number, n: number) => (year: number) => {
  const first = `${year}-${pad(month)}-01`;
  return addDays(first, ((weekday - dayOfWeek(first) + 7) % 7) + 7 * (n - 1));
};
const memorialDay = (year: number) => addDays(`${year}-05-31`, -((dayOfWeek(`${year}-05-31`) + 6) % 7));

/** Easter Sunday (Gregorian), by the anonymous algorithm. */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${pad(Math.floor(n / 31))}-${pad((n % 31) + 1)}`;
}

export const HOLIDAYS: { key: string; label: string; date: (year: number) => string }[] = [
  { key: "new_years_day", label: "New Year's Day", date: fixed(1, 1) },
  { key: "easter", label: "Easter Sunday", date: easter },
  { key: "memorial_day", label: "Memorial Day", date: memorialDay },
  { key: "independence_day", label: "Fourth of July", date: fixed(7, 4) },
  { key: "labor_day", label: "Labor Day", date: nth(9, 1, 1) },
  { key: "thanksgiving", label: "Thanksgiving", date: nth(11, 4, 4) },
  { key: "christmas_eve", label: "Christmas Eve", date: fixed(12, 24) },
  { key: "christmas_day", label: "Christmas Day", date: fixed(12, 25) },
  { key: "new_years_eve", label: "New Year's Eve", date: fixed(12, 31) },
];

const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

/** Why the store is closed on a date ("Christmas Day"), or null when it's open. */
export function closedReason(s: ClosureSettings, date: string): string | null {
  const oneOff = s.closedDates.find((d) => d.date === date);
  if (oneOff) return oneOff.name || "Closed day";
  const year = Number(date.slice(0, 4));
  const holiday = HOLIDAYS.find((h) => s.closedHolidays.includes(h.key) && h.date(year) === date);
  if (holiday) return holiday.label;
  const dow = dayOfWeek(date);
  return s.storeHours && s.storeHours[dow] === null ? `Closed ${WEEKDAYS[dow]}` : null;
}

/** The days a prep sheet covers. */
export interface PrepDays {
  /** The store is open on the prep day. When it isn't, nothing is needed. */
  open: boolean;
  /** The next day the prep has to last into, or null when the store then closes for more than a day. */
  next: string | null;
}

/**
 * Prep lasts into the next open day, so one closed day is skipped over. Food made before a
 * longer closure would sit too long, so then the prep covers nothing past the prep day.
 */
export function prepDays(date: string, isClosed: (date: string) => boolean): PrepDays {
  const next = [addDays(date, 1), addDays(date, 2)].find((d) => !isClosed(d)) ?? null;
  return { open: !isClosed(date), next };
}

/** The baker is off the day after a prep sheet, so its bread has to last until they're back. */
export interface BakerOff {
  /** The day off, or null when the store is closed that day anyway, so no extra bread is needed. */
  off: string | null;
  /** The next open day after the day off, or null when the store then closes for more than a day. */
  back: string | null;
}

export function bakerOffAfter(date: string, isClosed: (date: string) => boolean): BakerOff {
  const off = addDays(date, 1);
  return isClosed(off) ? { off: null, back: null } : { off, back: prepDays(off, isClosed).next };
}
