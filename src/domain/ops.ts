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

/** The day's four temp checks. */
export const TEMP_ROUNDS = [
  { round: 1, label: "Open", hint: "8 AM" },
  { round: 2, label: "Lunch", hint: "11 AM" },
  { round: 3, label: "Afternoon", hint: "3 PM" },
  { round: 4, label: "Evening", hint: "7 PM" },
] as const;

/** The first check of the day that still has items without a reading, or the last check when all are done. */
export function nextRound(checkpointIds: string[], logged: { checkpointId: string; round: number | null }[]): number {
  for (const { round } of TEMP_ROUNDS) {
    const done = new Set(logged.filter((l) => l.round === round).map((l) => l.checkpointId));
    if (checkpointIds.some((id) => !done.has(id))) return round;
  }
  return TEMP_ROUNDS.length;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function minutes(t: string): number {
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
