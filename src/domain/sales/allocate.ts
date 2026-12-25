import { D, Decimal, ZERO } from "../money";
import { addDays, daysBetweenInclusive } from "./sales";

/**
 * Reporting-only allocation of sales periods to a date window (a week, year to date).
 *
 * Stored sales are never split: a 15-day POS report stays one row. For a dashboard
 * window, a report that lies fully inside counts in full (exact). A report that only
 * partly overlaps is spread evenly across its days and the window takes its share of
 * days; that share is an estimate and is flagged as one.
 */

export interface AllocatablePeriod {
  startDate: string;
  endDate: string;
  netSales: string | null;
  netFoodSales: string | null;
  checkCount: number | null;
}

export interface WindowSales {
  netSales: Decimal;
  netFoodSales: Decimal;
  /** True when any period's net food sales were missing (the ratio can't be trusted). */
  foodMissing: boolean;
  /** Net sales and checks from periods that report a check count, for average check. */
  checkSales: Decimal;
  checks: Decimal;
  /** Days in the window covered by at least one period. */
  coveredDays: Set<string>;
  /** Number of periods that only partly overlap the window and were spread by day. */
  estimatedFrom: number;
}

export function overlapDays(a: { startDate: string; endDate: string }, from: string, to: string): number {
  const s = a.startDate > from ? a.startDate : from;
  const e = a.endDate < to ? a.endDate : to;
  return e < s ? 0 : daysBetweenInclusive(s, e);
}

export function allocateSales(periods: AllocatablePeriod[], from: string, to: string): WindowSales {
  const out: WindowSales = { netSales: ZERO, netFoodSales: ZERO, foodMissing: false, checkSales: ZERO, checks: ZERO, coveredDays: new Set(), estimatedFrom: 0 };
  for (const p of periods) {
    const days = overlapDays(p, from, to);
    if (!days) continue;
    const total = daysBetweenInclusive(p.startDate, p.endDate);
    const share = days === total ? D(1) : D(days).div(total);
    if (days !== total) out.estimatedFrom++;
    const net = p.netSales === null ? null : D(p.netSales).times(share);
    if (net) out.netSales = out.netSales.plus(net);
    if (p.netFoodSales === null) out.foodMissing = true;
    else out.netFoodSales = out.netFoodSales.plus(D(p.netFoodSales).times(share));
    if (p.checkCount !== null && net) {
      out.checkSales = out.checkSales.plus(net);
      out.checks = out.checks.plus(D(p.checkCount).times(share));
    }
    const s = p.startDate > from ? p.startDate : from;
    const e = p.endDate < to ? p.endDate : to;
    for (let d = s; d <= e; d = addDays(d, 1)) out.coveredDays.add(d);
  }
  return out;
}

/** Average check = net sales ÷ checks, only over periods that report checks. Null when there are none. */
export function averageCheck(w: Pick<WindowSales, "checkSales" | "checks">): Decimal | null {
  if (w.checks.lte(0)) return null;
  return w.checkSales.div(w.checks).toDecimalPlaces(2);
}
