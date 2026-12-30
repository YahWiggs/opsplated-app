/** Plain data the week board gets from the server. Money and hours are already formatted numbers. */

export interface BoardShift {
  id: string;
  employeeName: string | null;
  position: string | null;
  shiftDate: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  notes: string | null;
  hours: number;
  color: string;
  warnings: { tone: "bad" | "warn"; text: string }[];
  /** A pending swap or pick-up request on this shift. */
  swapPending: string | null;
  /** Placed by auto-fill and not changed since. */
  auto: boolean;
  /** Still ahead, so it can be swapped. */
  upcoming: boolean;
}

export interface BoardNote {
  id: string;
  noteDate: string;
  kind: string;
  title: string;
  details: string | null;
  atTime: string | null;
  headcount: number | null;
}

export interface BoardDay {
  date: string;
  dow: string;
  label: string;
  isToday: boolean;
  hours: number;
  cost: number | null;
  costMissing: number;
  sales: number | null;
  salesIsForecast: boolean;
  /** A manager typed their own estimate for this day. */
  salesIsSet: boolean;
  /** Why the store is closed this day, or null when it's open. */
  closed: string | null;
  /** What the forecast from past weeks says, before any manager estimate. */
  salesComputed: number | null;
  laborPct: number | null;
}

export interface BoardPerson {
  name: string;
  position: string | null;
  color: string;
  onRoster: boolean;
  /** Can't be given shifts, because this store only schedules people linked to a login. */
  noLogin: boolean;
  /** Their employee page, for managers. */
  href: string | null;
  hours: number;
  overtime: number;
  cost: number | null;
  /** On salary: cost is their weekly salary, whatever their hours. */
  salaried: boolean;
  minHours: number | null;
  maxHours: number | null;
  warnings: { tone: "bad" | "warn"; text: string }[];
  /** Per date: "off" (approved time off), "asked" (pending), "unavailable", a window like "7a–3p", or null. */
  dayStatus: Record<string, { kind: "off" | "asked" | "unavailable" | "window"; text: string } | undefined>;
}

export interface BoardData {
  /** Overtime pay as a multiple of the regular rate. */
  overtimeRate: number;
  /** Payroll taxes included in every cost here, as a percent of wages. */
  payrollTaxPercent: number;
  locationId: string;
  storeName: string;
  weekStart: string;
  prevWeek: string;
  nextWeek: string;
  thisWeek: string;
  days: BoardDay[];
  people: BoardPerson[];
  shifts: BoardShift[];
  notes: BoardNote[];
  positions: { name: string; color: string }[];
  presets: { label: string; start: string; end: string; breakMinutes: number; position: string | null }[];
  totals: { hours: number; cost: number | null; sales: number | null; laborPct: number | null; openShifts: number; warnings: number };
  laborTargetPct: number | null;
  manage: boolean;
  showPay: boolean;
  canRequest: boolean;
  /** Teammates waiting for this person to say whether they can cover. */
  askedToCover: number;
  published: boolean;
  publishedAt: string | null;
  changedSincePublish: boolean;
  visible: boolean;
  weekNote: string | null;
  myName: string;
  rosterNames: string[];
  /** People who can be given a shift. */
  canSchedule: string[];
  /** Null when auto-fill isn't on offer: the week is over, or this login can't write the schedule. */
  autoFill: { hasNeeds: boolean; weeks: { weekStart: string; shifts: number }[] } | null;
}
