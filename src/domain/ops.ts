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
  cold_hold: { min: null, max: "41", label: "Cooler / cold hold" },
  freezer: { min: null, max: "0", label: "Freezer" },
  hot_hold: { min: "135", max: null, label: "Hot hold" },
  cooking: { min: "165", max: null, label: "Cooking (final temp)" },
  receiving: { min: null, max: "41", label: "Receiving" },
  other: { min: null, max: null, label: "Other" },
};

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
