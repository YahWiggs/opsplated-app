import { businessDate } from "./calendar";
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

/** Whether an item is temped on a check. `due` is the day's pick when there is one; otherwise null rounds means every check. */
export function onRound(item: { rounds?: number[] | null; due?: number[] }, round: number): boolean {
  if (item.due) return item.due.includes(round);
  return !item.rounds || item.rounds.length === 0 || item.rounds.includes(round);
}

/** How many items a line or soup station temps on each check until a manager changes it. */
export const DEFAULT_TEMP_PICK = 3;

export const stationKey = (station: string | null | undefined) => (station ?? "").trim().toLowerCase();

const WHOLE_STATION = /cooler|freezer|fridge|refrigerator|walk-?\s?in|reach-?\s?in|deliver|receiving/;

/**
 * How many of a station's items each check temps, or 0 for all of them. Without a saved number, food held
 * together on a line or in a soup well gets a few; coolers, freezers, deliveries and items with no station get all.
 */
export function stationPick(station: string | null | undefined, kinds: string[], saved: Record<string, number>): number {
  const key = stationKey(station);
  if (!key) return 0;
  if (Object.hasOwn(saved, key)) return saved[key];
  const food = kinds.every((k) => k === "cold_hold" || k === "hot_hold");
  return food && !WHOLE_STATION.test(key) ? DEFAULT_TEMP_PICK : 0;
}

/** A repeatable number for a string, spread out enough to shuffle by. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Choose which items each of the day's checks temps, returned as `due` on every item. Within a station the
 * choice is random but depends only on the date, the items and what's logged, so everyone sees the same list.
 * Items not temped yet that day go first. Items already logged on a check count toward that check's number.
 */
export function pickTempItems<T extends { id: string; station: string | null; kind: string; rounds: number[] | null }>(
  items: T[],
  checks: { round: number }[],
  logged: { checkpointId: string; round: number | null }[],
  date: string,
  saved: Record<string, number>,
): (T & { due: number[] })[] {
  const due = new Map<string, number[]>(items.map((i) => [i.id, []]));
  const done = new Set(logged.map((l) => `${l.checkpointId}:${l.round}`));
  for (const key of new Set(items.map((i) => stationKey(i.station)))) {
    const station = items.filter((i) => stationKey(i.station) === key);
    const size = stationPick(key, station.map((i) => i.kind), saved) || station.length;
    const times = new Map<string, number>();
    for (const { round } of checks) {
      const isDone = (i: T) => done.has(`${i.id}:${round}`);
      const order = station
        .filter((i) => onRound({ rounds: i.rounds }, round))
        .map((i) => ({ i, done: isDone(i), times: times.get(i.id) ?? 0, shuffle: hash(`${date}|${round}|${i.id}`) }))
        .sort((a, b) => Number(b.done) - Number(a.done) || a.times - b.times || a.shuffle - b.shuffle);
      const picked = new Set(order.slice(0, size).map((o) => o.i.id));
      for (const id of picked) due.get(id)!.push(round);
      for (const i of station) if (picked.has(i.id) || isDone(i)) times.set(i.id, (times.get(i.id) ?? 0) + 1);
    }
  }
  return items.map((i) => ({ ...i, due: due.get(i.id)! }));
}

/** The first check of the day that still has items without a reading, or the last check when all are done. */
export function nextRound(
  checks: { round: number }[],
  items: { id: string; rounds?: number[] | null; due?: number[] }[],
  logged: { checkpointId: string; round: number | null }[],
): number {
  for (const { round } of checks) {
    const done = new Set(logged.filter((l) => l.round === round).map((l) => l.checkpointId));
    if (items.some((i) => onRound(i, round) && !done.has(i.id))) return round;
  }
  return checks[checks.length - 1]?.round ?? 1;
}

export interface LateSave {
  key: string;
  enteredAt: Date;
  enteredBy: string | null;
  round: number | null;
  added: number;
  changed: { name: string; from: string; to: string }[];
}

/**
 * The readings on a day's log that were entered after that day was over: their ids, and one entry per save
 * with what it added or changed, oldest first. `readings` are one day's, newest first.
 */
export function lateReadings(
  readings: { r: { id: string; checkpointId: string; round: number | null; businessDate: string; tempF: string; createdAt: Date; loggedBy: string | null }; name: string; enteredBy: string | null }[],
  timeZone: string,
  cutoff: string,
): { ids: Set<string>; saves: LateSave[] } {
  const ids = new Set<string>();
  const saves = new Map<string, LateSave>();
  const before = new Map<string, string>();
  for (const { r, name, enteredBy } of [...readings].reverse()) {
    const item = `${r.checkpointId}:${r.round}`;
    const from = before.get(item);
    before.set(item, r.tempF);
    if (businessDate(r.createdAt, timeZone, cutoff) <= r.businessDate) continue;
    ids.add(r.id);
    const key = `${r.createdAt.getTime()}:${r.loggedBy}:${r.round}`;
    const save = saves.get(key) ?? { key, enteredAt: r.createdAt, enteredBy, round: r.round, added: 0, changed: [] };
    if (from === undefined) save.added++;
    else save.changed.push({ name, from, to: r.tempF });
    saves.set(key, save);
  }
  return { ids, saves: [...saves.values()] };
}

/** Checks whose time plus the grace period has passed and that still have items without a reading. */
export function missedChecks(
  checks: TempCheck[],
  items: { id: string; rounds?: number[] | null; due?: number[] }[],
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
