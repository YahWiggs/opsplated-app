import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { invoices, locations, purchasePostings, salesPeriods, vendors } from "@/db/schema";
import { businessDate, recentWeeks } from "@/domain/calendar";
import { Metric, PeriodTotals, purchasingRatio, rollingPurchasingRatio, SpendCategory } from "@/domain/costEngine";
import { D, Decimal, ZERO } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { AllocatablePeriod, allocateSales } from "@/domain/sales/allocate";
import { LocationContext, requirePermission } from "../access";
import { closedDays } from "./closures";
import { ensureStandardVendors } from "./vendors";

/**
 * Purchasing dashboard (P1). Everything here is a purchasing ratio, never
 * food cost: food cost needs physical counts, which arrive in P2.
 */

export const PENDING_STATUSES = ["uploaded", "extracting", "needs_review", "duplicate", "failed"] as const;

export interface WeekRow {
  start: string;
  end: string;
  purchases: string;
  sales: string | null;
  missingSalesDates: string[];
  /** Reports spanning more than this week whose sales were spread by day (estimate). */
  estimatedFromPeriods: number;
  pendingInvoices: number;
  inProgress: boolean;
  ratio: SerializedMetric;
  rolling4: SerializedMetric;
  rolling8: SerializedMetric;
  rolling12: SerializedMetric;
}

/** Purchasing ratio over one multi-day POS period, on its own dates (never split into weeks). */
export interface PeriodRow {
  start: string;
  end: string;
  purchases: string;
  sales: string | null;
  pendingInvoices: number;
  ratio: SerializedMetric;
}

export interface SerializedMetric {
  value: string | null;
  status: Metric["status"];
  warnings: string[];
}

/** Flag a metric whose sales were spread by day from longer reports. */
function estimated(m: Metric, from: number): Metric {
  if (!from || m.value === null) return m;
  return { ...m, status: "partial", warnings: [...m.warnings, ESTIMATE_WARNING] };
}

export const ESTIMATE_WARNING = "Estimate: sales come from a report covering more than these dates, spread evenly by day. Upload sales that match these dates for exact figures.";

function toAllocatable(p: typeof salesPeriods.$inferSelect): AllocatablePeriod {
  return { startDate: p.startDate, endDate: p.endDate, netSales: p.netSales, netFoodSales: p.netFoodSales, checkCount: p.checkCount };
}

function ser(m: Metric): SerializedMetric {
  return { value: m.value?.toFixed(2) ?? null, status: m.status, warnings: m.warnings };
}

export async function purchasingDashboard(db: DbOrTx, ctx: LocationContext, opts: { weeks?: number; now?: Date } = {}) {
  requirePermission(ctx, "reports:read");
  const shown = Math.min(Math.max(opts.weeks ?? 12, 1), 52);
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(opts.now ?? new Date(), loc.timezone, loc.businessDayCutoff);
  const weeks = recentWeeks(today, loc.weekStart, shown + 11); // extra history for 12-week rolling
  const from = weeks[0].start;
  const to = weeks[weeks.length - 1].end;
  const categories = loc.cogsCategories as SpendCategory[];

  const postings = await db
    .select({ date: purchasePostings.businessDate, category: purchasePostings.category, amount: purchasePostings.amount, vendorId: purchasePostings.vendorId })
    .from(purchasePostings)
    .where(and(eq(purchasePostings.locationId, ctx.locationId), eq(purchasePostings.organizationId, ctx.organizationId), gte(purchasePostings.businessDate, from), lte(purchasePostings.businessDate, to)));

  const periods = await db
    .select()
    .from(salesPeriods)
    .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, to), gte(salesPeriods.endDate, from)));

  const pending = await db
    .select({ date: invoices.deliveryDate, n: sql<number>`count(*)::int` })
    .from(invoices)
    .where(and(eq(invoices.locationId, ctx.locationId), eq(invoices.organizationId, ctx.organizationId), inArray(invoices.status, [...PENDING_STATUSES])))
    .groupBy(invoices.deliveryDate);
  const undatedPending = pending.filter((p) => p.date === null).reduce((s, p) => s + p.n, 0);

  const closed = await closedDays(db, ctx, from, to);
  const totals: (PeriodTotals & { row: Omit<WeekRow, "ratio" | "rolling4" | "rolling8" | "rolling12"> })[] = weeks.map((w) => {
    const purchases = postings
      .filter((p) => p.date >= w.start && p.date <= w.end && categories.includes(p.category))
      .reduce((s, p) => s.plus(p.amount), ZERO);

    const inProgress = w.end >= today;
    const lastDate = inProgress ? addDays(today, -1) : w.end;
    // Reports that span more than this week (e.g. QU 15-day periods) are spread evenly
    // by day for this view only, and the week is marked as an estimate.
    const alloc = allocateSales(periods.map(toAllocatable), w.start, w.end);
    const missing: string[] = [];
    for (let d = w.start; d <= lastDate; d = addDays(d, 1)) if (!alloc.coveredDays.has(d) && !closed.has(d)) missing.push(d);
    const pendingInvoices = pending.filter((p) => p.date && p.date >= w.start && p.date <= w.end).reduce((s, p) => s + p.n, 0);
    const salesComplete = missing.length === 0 && !alloc.foodMissing && alloc.coveredDays.size > 0;
    const sales: Decimal | null = alloc.foodMissing ? null : alloc.netFoodSales.toDecimalPlaces(2);

    return {
      purchases,
      sales: sales ?? ZERO,
      salesComplete,
      purchasesComplete: pendingInvoices === 0,
      partial: inProgress,
      row: {
        start: w.start,
        end: w.end,
        purchases: purchases.toFixed(2),
        sales: sales === null ? null : sales.toFixed(2),
        missingSalesDates: missing,
        estimatedFromPeriods: alloc.estimatedFrom,
        pendingInvoices,
        inProgress,
      },
    };
  });

  const r4 = rollingPurchasingRatio(totals, 4);
  const r8 = rollingPurchasingRatio(totals, 8);
  const r12 = rollingPurchasingRatio(totals, 12);
  const rows: WeekRow[] = totals.map((t, i) => ({
    ...t.row,
    ratio: ser(estimated(purchasingRatio(t), t.row.estimatedFromPeriods)),
    rolling4: ser(r4[i]),
    rolling8: ser(r8[i]),
    rolling12: ser(r12[i]),
  }));
  const visible = rows.slice(-shown);

  // Category and vendor spend over the visible range.
  const rangeStart = visible[0].start;
  const inRange = postings.filter((p) => p.date >= rangeStart);
  const byCategory = new Map<string, Decimal>();
  const byVendor = new Map<string, Decimal>();
  for (const p of inRange) {
    byCategory.set(p.category, (byCategory.get(p.category) ?? ZERO).plus(p.amount));
    if (p.vendorId) byVendor.set(p.vendorId, (byVendor.get(p.vendorId) ?? ZERO).plus(p.amount));
  }
  // Every vendor on file is listed, so pre-added ones (BJ's, Sam's Club...) show at $0 until their first receipt.
  await ensureStandardVendors(db, ctx.organizationId);
  const vendorNames = await db.select({ id: vendors.id, name: vendors.name, deletedAt: vendors.deletedAt }).from(vendors).where(eq(vendors.organizationId, ctx.organizationId));
  for (const v of vendorNames) if (!v.deletedAt && !byVendor.has(v.id)) byVendor.set(v.id, ZERO);

  // Multi-day POS periods (e.g. QU's 15-day Summary Report) don't fit inside a week,
  // so they get their own purchasing ratio over their own dates.
  const lookback = addDays(today, -186);
  const longPeriods = await db
    .select()
    .from(salesPeriods)
    .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.active, true), eq(salesPeriods.granularity, "period"), gte(salesPeriods.endDate, lookback), lte(salesPeriods.endDate, today)));
  let periodRows: PeriodRow[] = [];
  if (longPeriods.length) {
    const pFrom = longPeriods.reduce((m, p) => (p.startDate < m ? p.startDate : m), longPeriods[0].startDate);
    const pPostings = await db
      .select({ date: purchasePostings.businessDate, category: purchasePostings.category, amount: purchasePostings.amount })
      .from(purchasePostings)
      .where(and(eq(purchasePostings.locationId, ctx.locationId), eq(purchasePostings.organizationId, ctx.organizationId), gte(purchasePostings.businessDate, pFrom), lte(purchasePostings.businessDate, today)));
    periodRows = longPeriods
      .sort((a, b) => (a.startDate < b.startDate ? 1 : -1))
      .map((p) => {
        const purchases = pPostings.filter((x) => x.date >= p.startDate && x.date <= p.endDate && categories.includes(x.category)).reduce((s, x) => s.plus(x.amount), ZERO);
        const pendingInvoices = pending.filter((x) => x.date && x.date >= p.startDate && x.date <= p.endDate).reduce((s, x) => s + x.n, 0);
        const ratio = purchasingRatio({ purchases, sales: p.netFoodSales === null ? ZERO : D(p.netFoodSales), salesComplete: p.netFoodSales !== null, purchasesComplete: pendingInvoices === 0, partial: false });
        return { start: p.startDate, end: p.endDate, purchases: purchases.toFixed(2), sales: p.netFoodSales === null ? null : D(p.netFoodSales).toFixed(2), pendingInvoices, ratio: ser(ratio) };
      });
  }

  const reviewQueue = pending.reduce((s, p) => s + p.n, 0);
  return {
    periods: periodRows,
    generatedAt: new Date().toISOString(),
    today,
    location: { id: loc.id, name: loc.name, timezone: loc.timezone, weekStart: loc.weekStart, cogsCategories: categories, foodTargetPercent: loc.foodTargetPercent },
    weeks: visible.reverse(),
    categorySpend: [...byCategory.entries()].map(([category, amount]) => ({ category, amount: amount.toFixed(2) })).sort((a, b) => D(b.amount).cmp(a.amount)),
    vendorSpend: [...byVendor.entries()]
      .map(([id, amount]) => ({ id, name: vendorNames.find((v) => v.id === id)?.name ?? "Unknown vendor", amount: amount.toFixed(2) }))
      .sort((a, b) => D(b.amount).cmp(a.amount) || a.name.localeCompare(b.name)),
    reviewQueue,
    undatedPending,
  };
}

/** Drill-down: every ledger row and sales period behind one week's numbers. */
export async function weekDetail(db: DbOrTx, ctx: LocationContext, start: string) {
  requirePermission(ctx, "reports:read");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error("Invalid week");
  const end = addDays(start, 6);
  const [loc] = await db.select().from(locations).where(and(eq(locations.id, ctx.locationId), isNull(locations.deletedAt)));
  const postings = await db
    .select({
      id: purchasePostings.id,
      date: purchasePostings.businessDate,
      category: purchasePostings.category,
      kind: purchasePostings.kind,
      amount: purchasePostings.amount,
      invoiceId: purchasePostings.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      vendorName: vendors.name,
    })
    .from(purchasePostings)
    .innerJoin(invoices, eq(invoices.id, purchasePostings.invoiceId))
    .leftJoin(vendors, eq(vendors.id, purchasePostings.vendorId))
    .where(and(eq(purchasePostings.locationId, ctx.locationId), eq(purchasePostings.organizationId, ctx.organizationId), gte(purchasePostings.businessDate, start), lte(purchasePostings.businessDate, end)))
    .orderBy(purchasePostings.businessDate);
  const periods = await db
    .select()
    .from(salesPeriods)
    .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, end), gte(salesPeriods.endDate, start)))
    .orderBy(salesPeriods.startDate);
  return { start, end, cogsCategories: loc.cogsCategories, postings, periods };
}
