import { D, Decimal, sum, ZERO } from "./money";

/** Kitchen-operations math: temp ranges, shift hours, prep amounts and budget totals. */

export function tempInRange(temp: Decimal.Value, minF: Decimal.Value | null, maxF: Decimal.Value | null): boolean {
  const t = D(temp);
  if (minF !== null && t.lt(minF)) return false;
  if (maxF !== null && t.gt(maxF)) return false;
  return true;
}

/** Food-safety defaults (°F) a new checkpoint starts with. Stores can change them. */
export const TEMP_DEFAULTS: Record<string, { min: string | null; max: string | null; label: string }> = {
  cold_hold: { min: "34", max: "40", label: "Cold (cooler, cold table, cold food)" },
  freezer: { min: null, max: "0", label: "Freezer" },
  hot_hold: { min: "135", max: null, label: "Hot (hot well, soup, hot hold)" },
  cooking: { min: "165", max: null, label: "Cooking (final temp)" },
  receiving: { min: null, max: "41", label: "Receiving (deliveries)" },
  other: { min: null, max: null, label: "Other" },
};

export interface TempCheck {
  round: number;
  label: string;
  /** HH:MM local time the check is due. */
  time: string;
}

/** The default four temp checks a day. A location can rename them, change times, or use 1 to 6 checks. */
export const DEFAULT_TEMP_CHECKS: TempCheck[] = [
  { round: 1, label: "Open", time: "08:00" },
  { round: 2, label: "Lunch", time: "11:00" },
  { round: 3, label: "Afternoon", time: "15:00" },
  { round: 4, label: "Evening", time: "19:00" },
];
export const MAX_TEMP_CHECKS = 6;

/** "15:30" → "3:30 PM", "08:00" → "8 AM". */
export function clockLabel(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const ap = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${ap}` : `${h12} ${ap}`;
}

/** Whether an item is temped on a check. Null rounds means every check. */
export function onRound(item: { rounds?: number[] | null }, round: number): boolean {
  return !item.rounds || item.rounds.length === 0 || item.rounds.includes(round);
}

/** The first check of the day that still has items without a reading, or the last check when all are done. */
export function nextRound(
  checks: { round: number }[],
  items: { id: string; rounds?: number[] | null }[],
  logged: { checkpointId: string; round: number | null }[],
): number {
  for (const { round } of checks) {
    const done = new Set(logged.filter((l) => l.round === round).map((l) => l.checkpointId));
    if (items.some((i) => onRound(i, round) && !done.has(i.id))) return round;
  }
  return checks[checks.length - 1]?.round ?? 1;
}

/** Checks whose time plus the grace period has passed and that still have items without a reading. */
export function missedChecks(
  checks: TempCheck[],
  items: { id: string; rounds?: number[] | null }[],
  logged: { checkpointId: string; round: number | null }[],
  /** Minutes since midnight of the business date (past 24 h after midnight, before the cutoff). */
  now: number,
  lateAfterMinutes: number,
): TempCheck[] {
  return checks.filter((c) => {
    if (minutes(c.time) + lateAfterMinutes > now) return false;
    const done = new Set(logged.filter((l) => l.round === c.round).map((l) => l.checkpointId));
    return items.some((i) => onRound(i, c.round) && !done.has(i.id));
  });
}

/** Ice water should read 32°F and boiling water 212°F (at sea level), each within 2°F. */
export function calibrationPassed(method: "ice" | "boiling", readingF: Decimal.Value): boolean {
  const target = method === "ice" ? 32 : 212;
  return D(readingF).minus(target).abs().lte(2);
}

/** How many to order: par minus on hand, rounded up to whole units, never negative. */
export function orderNeeded(par: Decimal.Value, onHand: Decimal.Value | null): Decimal {
  return prepNeeded(par, onHand).ceil();
}

/**
 * Sales forecast per date: the average of the same weekday over the most recent `weeks`
 * days with sales before that date. Null when there is no history for that weekday.
 */
export function forecastSales(history: { date: string; netSales: string }[], dates: string[], weeks = 4) {
  const sorted = [...history].sort((a, b) => (a.date < b.date ? 1 : -1));
  return dates.map((date) => {
    const dow = dayIndex(date);
    const same = sorted.filter((h) => h.date < date && dayIndex(h.date) === dow).slice(0, weeks);
    const forecast = same.length ? sum(same.map((h) => D(h.netSales))).div(same.length) : null;
    return { date, forecast, basedOn: same.length };
  });
}

function dayIndex(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export interface Availability {
  weekday: number;
  unavailable: boolean;
  fromTime: string | null;
  toTime: string | null;
}

/** Why a shift falls outside someone's availability, or null when it fits (or nothing is on file). */
export function availabilityConflict(avail: Availability | undefined, start: string, end: string): string | null {
  if (!avail) return null;
  if (avail.unavailable) return "not available this day";
  if (!avail.fromTime && !avail.toTime) return null;
  const s = minutes(start);
  let e = minutes(end);
  if (e <= s) e += 24 * 60;
  const from = avail.fromTime ? minutes(avail.fromTime) : 0;
  let to = avail.toTime ? minutes(avail.toTime) : 24 * 60;
  if (to <= from) to += 24 * 60;
  if (s < from || e > to) return `available ${avail.fromTime ? clockLabel(avail.fromTime) : "open"}–${avail.toTime ? clockLabel(avail.toTime) : "close"}`;
  return null;
}

/** Kitchen sections a manager can hide from the Kitchen page. */
export const KITCHEN_FEATURES = [
  { key: "temps", label: "Temp logs" },
  { key: "prep", label: "Prep sheet" },
  { key: "checklists", label: "Checklists" },
  { key: "schedule", label: "Schedule and availability" },
  { key: "requests", label: "Employee requests" },
  { key: "waste", label: "Waste" },
  { key: "orders", label: "Order guide" },
  { key: "forecast", label: "Sales forecast" },
  { key: "log", label: "Manager log book" },
  { key: "eod", label: "End of day" },
  { key: "budget", label: "Budget" },
] as const;

/** Alerts shown on the Kitchen page. Each can be turned off. */
export const ALERT_KINDS = [
  { key: "temp_missed", label: "A temp check is late or missed" },
  { key: "temp_out", label: "Something was out of temp today" },
  { key: "temp_signoff", label: "Yesterday's temp log isn't signed off" },
  { key: "calibration", label: "No thermometer calibration in the last 7 days" },
  { key: "checklist", label: "A checklist is past its due time and not finished" },
  { key: "prep", label: "Prep items still not done" },
  { key: "requests", label: "Employee requests waiting for an answer" },
  { key: "orders", label: "Order guide items below par with nothing ordered" },
  { key: "eod", label: "Yesterday's end-of-day report isn't done" },
  { key: "budget", label: "Budget items past their target date" },
] as const;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function minutes(t: string): number {
  if (!TIME.test(t)) throw new Error(`Bad time ${t}`);
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

/** Paid hours of a shift. An end at or before the start means the shift crosses midnight. */
export function shiftHours(start: string, end: string, breakMinutes = 0): Decimal {
  let span = minutes(end) - minutes(start);
  if (span <= 0) span += 24 * 60;
  return D(Math.max(span - breakMinutes, 0)).div(60);
}

/** How much to prep: par minus what's on hand, never negative. Unknown on-hand means full par. */
export function prepNeeded(par: Decimal.Value, onHand: Decimal.Value | null): Decimal {
  if (onHand === null) return D(par);
  return Decimal.max(D(par).minus(onHand), ZERO);
}

export interface BudgetRow {
  status: string;
  priority: string;
  estimatedCost: string | null;
  actualCost: string | null;
  targetDate: string | null;
  purchasedOn: string | null;
}

/**
 * Budget roll-up. "Open" is everything planned or approved. "Next 90 days" is open items
 * whose target date falls in the window or is already past. "Spent" is purchased items
 * dated in the given year (actual cost, falling back to the estimate).
 */
export function budgetSummary(rows: BudgetRow[], today: string, in90: string) {
  const open = rows.filter((r) => r.status === "planned" || r.status === "approved");
  const est = (r: BudgetRow) => D(r.estimatedCost ?? 0);
  const year = today.slice(0, 4);
  const purchased = rows.filter((r) => r.status === "purchased" && (r.purchasedOn ?? "").startsWith(year));
  return {
    openCount: open.length,
    openTotal: sum(open.map(est)),
    urgentTotal: sum(open.filter((r) => r.priority === "urgent").map(est)),
    next90Total: sum(open.filter((r) => r.targetDate !== null && r.targetDate <= in90).map(est)),
    overdueCount: open.filter((r) => r.targetDate !== null && r.targetDate < today).length,
    unestimatedCount: open.filter((r) => r.estimatedCost === null).length,
    spentYtd: sum(purchased.map((r) => D(r.actualCost ?? r.estimatedCost ?? 0))),
  };
}

/** "Finish table: Sliced tomatoes" → station "Finish table", name "Sliced tomatoes". Lines without a colon have no station. */
export function parseCheckpointLine(line: string): { station: string | null; name: string } | null {
  const t = line.trim();
  if (!t) return null;
  const i = t.indexOf(":");
  if (i <= 0 || i === t.length - 1) return { station: null, name: t };
  return { station: t.slice(0, i).trim(), name: t.slice(i + 1).trim() };
}

/** "Chili, chicken noodle, Aujus" → one name per item. Commas inside parentheses stay: "Ranch (cups, bottles)" is one item. */
export function splitItemNames(text: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (i === text.length || (ch === "," && (depth === 0 || !text.includes(")", i)))) {
      const name = text.slice(start, i).trim();
      if (name) names.push(name);
      start = i + 1;
    }
  }
  return names;
}
