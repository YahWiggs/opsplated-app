import { D, Decimal, ZERO, parseAmount } from "../money";

/**
 * Sales import rules from spec section 6.
 *
 * - Sales tax, tips and gift card issuance are never sales.
 * - Refunds are subtracted only if the POS did not already net them out.
 * - Weekly summaries stay weekly. We never fabricate daily splits.
 * - Overlapping periods are blocked until a manager replaces or reconciles.
 */

/** A day, a week, or a longer POS reporting period (e.g. a 15-day export). Never split into days. */
export type Granularity = "daily" | "weekly" | "period";

/** Longest multi-day period we accept as one block. */
export const MAX_PERIOD_DAYS = 31;

export interface SummaryRowInput {
  startDate: string; // YYYY-MM-DD business date
  endDate: string; // same as startDate for daily rows
  netFood?: string | null;
  netBeverage?: string | null;
  netOther?: string | null;
  /** Used only when category split is missing. */
  netTotal?: string | null;
  discounts?: string | null;
  refunds?: string | null;
  tax?: string | null;
  tips?: string | null;
  giftCardSold?: string | null;
  /** Number of checks (orders) in the period, for average check. */
  checkCount?: string | null;
  /** Did the POS already subtract refunds from the net figures? Set per POS template. */
  refundsIncludedInNet: boolean;
  /** Does any net figure include gift card issuance? Set per POS template. */
  giftCardsIncludedInNet?: boolean;
}

export interface NormalizedSales {
  startDate: string;
  endDate: string;
  granularity: Granularity;
  netFoodSales: Decimal | null;
  netBeverageSales: Decimal | null;
  netOtherSales: Decimal | null;
  netSales: Decimal | null;
  discounts: Decimal;
  refunds: Decimal;
  tax: Decimal;
  tips: Decimal;
  giftCardSold: Decimal;
  /** Checks (orders) in the period; null when the source doesn't say. */
  checkCount: number | null;
  warnings: string[];
}

export function daysBetweenInclusive(start: string, end: string): number {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error(`Invalid date range ${start}–${end}`);
  return Math.round((b - a) / 86_400_000) + 1;
}

export function granularityOf(start: string, end: string): Granularity {
  const days = daysBetweenInclusive(start, end);
  if (days === 1) return "daily";
  if (days === 7) return "weekly";
  if (days > 1 && days <= MAX_PERIOD_DAYS) return "period";
  throw new Error(`Sales periods must be one day up to ${MAX_PERIOD_DAYS} days; got ${days} days (${start} to ${end}).`);
}

export function normalizeSummaryRow(r: SummaryRowInput): NormalizedSales {
  const warnings: string[] = [];
  const granularity = granularityOf(r.startDate, r.endDate);
  const amt = (v: string | null | undefined) => (v === undefined || v === null || v === "" ? null : parseAmount(v));

  let food = amt(r.netFood);
  const bev = amt(r.netBeverage);
  let other = amt(r.netOther);
  const total = amt(r.netTotal);
  const refunds = (amt(r.refunds) ?? ZERO).abs();
  const giftCards = (amt(r.giftCardSold) ?? ZERO).abs();

  if (!r.refundsIncludedInNet && refunds.gt(0)) {
    // Refunds without a category split are taken from food by policy only when food is the sole category.
    if (food !== null && bev === null && other === null) food = food.minus(refunds);
    else warnings.push("Refunds are not split by category; review food vs beverage net sales.");
  }

  if (r.giftCardsIncludedInNet && giftCards.gt(0)) {
    if (other !== null) other = other.minus(giftCards);
    else warnings.push("Gift card sales appear to be included in net sales but could not be removed automatically.");
  }

  let netSales: Decimal | null = null;
  if (food !== null || bev !== null || other !== null) {
    netSales = (food ?? ZERO).plus(bev ?? ZERO).plus(other ?? ZERO);
    if (total !== null && total.minus(netSales).abs().gt("0.02") && !r.giftCardsIncludedInNet && r.refundsIncludedInNet) {
      warnings.push(`Category totals (${netSales.toFixed(2)}) do not match the report's net total (${total.toFixed(2)}).`);
    }
  } else if (total !== null) {
    netSales = total;
    if (!r.refundsIncludedInNet && refunds.gt(0)) netSales = netSales.minus(refunds);
    if (r.giftCardsIncludedInNet && giftCards.gt(0)) netSales = netSales.minus(giftCards);
    warnings.push("No food/beverage split. Purchasing ratio needs net food sales.");
  } else {
    warnings.push("No net sales found.");
  }

  for (const [name, v] of [["food", food], ["beverage", bev], ["other", other]] as const) {
    if (v !== null && v.isNeg()) warnings.push(`Net ${name} sales are negative. Check refunds.`);
  }

  let checkCount: number | null = null;
  if (r.checkCount !== undefined && r.checkCount !== null && r.checkCount.trim() !== "") {
    const c = parseAmount(r.checkCount);
    if (!c || c.isNeg() || !c.isInteger()) throw new Error(`Check count must be a whole number; got "${r.checkCount}".`);
    checkCount = c.toNumber();
  }

  return {
    startDate: r.startDate,
    endDate: r.endDate,
    granularity,
    checkCount,
    netFoodSales: food,
    netBeverageSales: bev,
    netOtherSales: other,
    netSales,
    discounts: (amt(r.discounts) ?? ZERO).abs(),
    refunds,
    tax: (amt(r.tax) ?? ZERO).abs(),
    tips: (amt(r.tips) ?? ZERO).abs(),
    giftCardSold: giftCards,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Overlaps
// ---------------------------------------------------------------------------

export interface PeriodRef {
  id: string;
  startDate: string;
  endDate: string;
  granularity: Granularity;
}

export function overlaps(a: { startDate: string; endDate: string }, b: { startDate: string; endDate: string }) {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

export interface OverlapConflict {
  incoming: { startDate: string; endDate: string };
  existing: PeriodRef;
  kind: "same_period" | "daily_inside_weekly" | "weekly_covers_daily" | "partial";
}

/** Find conflicts between incoming periods and already-approved sales periods. */
export function findOverlaps(incoming: { startDate: string; endDate: string; granularity: Granularity }[], existing: PeriodRef[]): OverlapConflict[] {
  const conflicts: OverlapConflict[] = [];
  // Conflicts inside the same upload.
  const sorted = [...incoming].sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (let i = 1; i < sorted.length; i++) {
    if (overlaps(sorted[i - 1], sorted[i])) {
      conflicts.push({ incoming: sorted[i], existing: { id: "(same file)", ...sorted[i - 1] }, kind: "partial" });
    }
  }
  for (const inc of incoming) {
    for (const ex of existing) {
      if (!overlaps(inc, ex)) continue;
      let kind: OverlapConflict["kind"] = "partial";
      if (inc.startDate === ex.startDate && inc.endDate === ex.endDate) kind = "same_period";
      else if (inc.granularity === "daily" && ex.granularity !== "daily") kind = "daily_inside_weekly";
      else if (inc.granularity !== "daily" && ex.granularity === "daily") kind = "weekly_covers_daily";
      conflicts.push({ incoming: { startDate: inc.startDate, endDate: inc.endDate }, existing: ex, kind });
    }
  }
  return conflicts;
}

export type OverlapResolution = "replace" | "reconcile";

/**
 * Compare an incoming weekly total against existing daily rows for the same week.
 * Used for "reconcile" resolution: nothing is added; the manager sees the difference.
 */
export function reconcileWeekAgainstDays(weeklyNetSales: Decimal.Value, dailyNetSales: Decimal.Value[], tolerance: Decimal.Value = "0.02") {
  const daysSum = dailyNetSales.reduce<Decimal>((s, v) => s.plus(v), ZERO);
  const diff = D(weeklyNetSales).minus(daysSum);
  return { daysSum, difference: diff, matches: diff.abs().lte(tolerance), daysPresent: dailyNetSales.length };
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Business dates in [start, end] not covered by any approved daily or weekly period. */
export function missingDates(start: string, end: string, covered: { startDate: string; endDate: string }[]): string[] {
  const missing: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (!covered.some((c) => c.startDate <= d && d <= c.endDate)) missing.push(d);
  }
  return missing;
}
