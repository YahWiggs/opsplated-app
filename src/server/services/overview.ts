import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { invoices, itemSalesImports, itemSalesLines, locations, menuItems, purchasePostings, salesPeriods } from "@/db/schema";
import { businessDate, startOfWeek } from "@/domain/calendar";
import { purchasingRatio, SpendCategory } from "@/domain/costEngine";
import { D, Decimal, ZERO } from "@/domain/money";
import { allocateSales, averageCheck, overlapDays } from "@/domain/sales/allocate";
import { addDays, daysBetweenInclusive } from "@/domain/sales/sales";
import { LocationContext, requirePermission } from "../access";
import { closedDays } from "./closures";
import { ESTIMATE_WARNING, PENDING_STATUSES, SerializedMetric } from "./reports";
import { resolvePosNames } from "./recipes";

/**
 * Overview KPIs: the last full week next to year to date, average check, and top sellers.
 * Read-only reporting. Sales that span more than a window are spread by day and flagged.
 */

export interface WindowKpis {
  start: string;
  end: string;
  netSales: string | null;
  netFoodSales: string | null;
  foodPurchases: string;
  ratio: SerializedMetric;
  averageCheck: string | null;
  checks: string | null;
  /** Days in the window without sales. */
  missingSalesDays: number;
  estimated: boolean;
  pendingInvoices: number;
}

export interface TopItem {
  name: string;
  quantity: string;
  netSales: string | null;
  linked: boolean;
}

const WEEKS_TO_SEARCH = 8;
/** Combo wrapper lines (the meal deal upcharge) are not a menu item on their own. */
const COMBO_LINE = /\b(meal deal|combo)\b/i;

const PREFIX = /^([A-Za-z]+\d*)-(?=.+)/;

/**
 * POS menu prefixes like "Lotz2-" that start many names. QU renames these when the menu
 * changes ("Lotz-" then "Lotz2-"), so the same item shows up under two names. A prefix
 * counts only when at least 10 names use it, so ordinary hyphenated names are left alone.
 */
export function posMenuPrefixes(names: string[]): Set<string> {
  const counts = new Map<string, Set<string>>();
  for (const n of names) {
    const m = PREFIX.exec(n);
    if (!m) continue;
    const set = counts.get(m[1]) ?? new Set();
    set.add(n);
    counts.set(m[1], set);
  }
  return new Set([...counts.entries()].filter(([, s]) => s.size >= 10).map(([p]) => p));
}

export function stripMenuPrefix(name: string, prefixes: Set<string>): string {
  const m = PREFIX.exec(name);
  return m && prefixes.has(m[1]) ? name.slice(m[0].length) : name;
}

/** Average net sales per unit below this marks a product mix line as a build/add-on line, not a menu item. */
export const MIN_ITEM_PRICE = "1.00";

function serMetric(m: ReturnType<typeof purchasingRatio>): SerializedMetric {
  return { value: m.value?.toFixed(2) ?? null, status: m.status, warnings: m.warnings };
}

export async function overviewKpis(db: DbOrTx, ctx: LocationContext, opts: { now?: Date } = {}) {
  requirePermission(ctx, "reports:read");
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(opts.now ?? new Date(), loc.timezone, loc.businessDayCutoff);
  const yesterday = addDays(today, -1);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const lastWeekStart = addDays(startOfWeek(today, loc.weekStart), -7);
  const searchFrom = addDays(lastWeekStart, -7 * (WEEKS_TO_SEARCH - 1));
  const from = searchFrom < yearStart ? searchFrom : yearStart;
  const categories = loc.cogsCategories as SpendCategory[];
  const scope = and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.organizationId, ctx.organizationId));

  const periods = (
    await db
      .select()
      .from(salesPeriods)
      .where(and(scope, eq(salesPeriods.active, true), lte(salesPeriods.startDate, yesterday), gte(salesPeriods.endDate, from)))
  ).map((p) => ({ startDate: p.startDate, endDate: p.endDate, netSales: p.netSales, netFoodSales: p.netFoodSales, checkCount: p.checkCount }));

  const postings = await db
    .select({ date: purchasePostings.businessDate, category: purchasePostings.category, amount: purchasePostings.amount })
    .from(purchasePostings)
    .where(and(eq(purchasePostings.locationId, ctx.locationId), eq(purchasePostings.organizationId, ctx.organizationId), gte(purchasePostings.businessDate, from), lte(purchasePostings.businessDate, today)));

  const pending = await db
    .select({ date: invoices.deliveryDate, n: sql<number>`count(*)::int` })
    .from(invoices)
    .where(and(eq(invoices.locationId, ctx.locationId), eq(invoices.organizationId, ctx.organizationId), inArray(invoices.status, [...PENDING_STATUSES])))
    .groupBy(invoices.deliveryDate);

  const closed = [...(await closedDays(db, ctx, from, yesterday)).keys()];

  const foodPurchases = (s: string, e: string) =>
    postings.filter((p) => p.date >= s && p.date <= e && categories.includes(p.category)).reduce((t, p) => t.plus(p.amount), ZERO);
  const pendingIn = (s: string, e: string) => pending.filter((p) => p.date && p.date >= s && p.date <= e).reduce((t, p) => t + p.n, 0);

  function windowKpis(s: string, e: string): WindowKpis {
    const a = allocateSales(periods, s, e);
    const days = daysBetweenInclusive(s, e);
    const missing = days - a.coveredDays.size - closed.filter((d) => d >= s && d <= e && !a.coveredDays.has(d)).length;
    const purchases = foodPurchases(s, e);
    const pendingInvoices = pendingIn(s, e);
    let ratio = purchasingRatio({
      purchases,
      sales: a.foodMissing ? ZERO : a.netFoodSales,
      salesComplete: missing === 0 && !a.foodMissing && a.coveredDays.size > 0,
      purchasesComplete: pendingInvoices === 0,
      partial: false,
    });
    if (a.estimatedFrom && ratio.value !== null) ratio = { ...ratio, status: "partial", warnings: [...ratio.warnings, ESTIMATE_WARNING] };
    if (missing > 0 && a.coveredDays.size > 0) ratio = { ...ratio, warnings: [...ratio.warnings, `${missing} day(s) have no sales uploaded.`] };
    const avg = averageCheck(a);
    const hasSales = a.coveredDays.size > 0;
    return {
      start: s,
      end: e,
      netSales: hasSales ? a.netSales.toFixed(2) : null,
      netFoodSales: hasSales && !a.foodMissing ? a.netFoodSales.toFixed(2) : null,
      foodPurchases: purchases.toFixed(2),
      ratio: serMetric(ratio),
      averageCheck: avg?.toFixed(2) ?? null,
      checks: a.checks.gt(0) ? a.checks.toDecimalPlaces(0).toFixed(0) : null,
      missingSalesDays: missing,
      estimated: a.estimatedFrom > 0,
      pendingInvoices,
    };
  }

  // Past week: the last full week. If its sales aren't uploaded yet (POS reports often
  // come every two weeks), fall back to the most recent full week that has sales.
  const lastFull = { start: lastWeekStart, end: addDays(lastWeekStart, 6) };
  let week = windowKpis(lastFull.start, lastFull.end);
  let weekIsLatest = true;
  if (week.netSales === null) {
    for (let i = 1; i < WEEKS_TO_SEARCH; i++) {
      const s = addDays(lastWeekStart, -7 * i);
      const k = windowKpis(s, addDays(s, 6));
      if (k.netSales !== null) {
        week = k;
        weekIsLatest = false;
        break;
      }
    }
  }

  // Year to date, over the dates that have sales (from the first to the last sales day this year).
  const ytdAlloc = allocateSales(periods, yearStart, yesterday);
  const ytdDays = [...ytdAlloc.coveredDays].sort();
  let ytd: (WindowKpis & { weeklyNetSales: string | null; weeklyFoodPurchases: string | null }) | null = null;
  if (ytdDays.length) {
    const k = windowKpis(ytdDays[0], ytdDays[ytdDays.length - 1]);
    const weeks = D(daysBetweenInclusive(k.start, k.end)).div(7);
    const coveredWeeks = D(ytdDays.length).div(7);
    ytd = {
      ...k,
      weeklyNetSales: k.netSales ? D(k.netSales).div(coveredWeeks).toFixed(2) : null,
      weeklyFoodPurchases: D(k.foodPurchases).div(weeks).toFixed(2),
    };
  }

  // Average check, last 8 full weeks (newest first), for the trend under the card.
  const checkTrend: { start: string; end: string; averageCheck: string | null; checks: string | null; estimated: boolean }[] = [];
  for (let i = 0; i < WEEKS_TO_SEARCH; i++) {
    const s = addDays(lastWeekStart, -7 * i);
    const a = allocateSales(periods, s, addDays(s, 6));
    checkTrend.push({ start: s, end: addDays(s, 6), averageCheck: averageCheck(a)?.toFixed(2) ?? null, checks: a.checks.gt(0) ? a.checks.toDecimalPlaces(0).toFixed(0) : null, estimated: a.estimatedFrom > 0 && a.checks.gt(0) });
  }
  const hasCheckCounts = periods.some((p) => p.checkCount !== null);

  const top = await topSellers(db, ctx, [
    { key: "week", start: week.start, end: week.end },
    { key: "ytd", start: yearStart, end: yesterday },
  ]);

  return {
    today,
    week: { ...week, isLatestFullWeek: weekIsLatest, latestFullWeek: lastFull },
    ytd,
    yearStart,
    checkTrend,
    hasCheckCounts,
    topItems: top,
  };
}

/** Percent change of a week figure against a year-to-date comparison figure. Null when either is missing. */
export function changeVs(week: string | null | undefined, base: string | null | undefined): string | null {
  if (week === null || week === undefined || base === null || base === undefined) return null;
  const b = D(base);
  if (b.lte(0)) return null;
  return D(week).minus(b).div(b).times(100).toFixed(1);
}

/**
 * Top 5 menu items by units sold in each window, from approved item sales (product mix).
 * POS names are rolled up to their linked menu item. Modifiers and ignored names are left out.
 * Item exports that cover a longer range than a window are spread by day (flagged).
 */
async function topSellers(db: DbOrTx, ctx: LocationContext, windows: { key: "week" | "ytd"; start: string; end: string }[]) {
  const from = windows.reduce((m, w) => (w.start < m ? w.start : m), windows[0].start);
  const to = windows.reduce((m, w) => (w.end > m ? w.end : m), windows[0].end);
  const imports = await db
    .select({ id: itemSalesImports.id, startDate: itemSalesImports.startDate, endDate: itemSalesImports.endDate })
    .from(itemSalesImports)
    .where(and(eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.organizationId, ctx.organizationId), eq(itemSalesImports.active, true), lte(itemSalesImports.startDate, to), gte(itemSalesImports.endDate, from)));
  const empty = { week: [] as TopItem[], ytd: [] as TopItem[], weekEstimated: false, hasItemSales: false };
  if (!imports.length) return empty;
  const lines = await db
    .select({ importId: itemSalesLines.importId, date: itemSalesLines.businessDate, alias: itemSalesLines.alias, rawName: itemSalesLines.rawName, quantity: itemSalesLines.quantity, netSales: itemSalesLines.netSales })
    .from(itemSalesLines)
    .where(and(eq(itemSalesLines.organizationId, ctx.organizationId), inArray(itemSalesLines.importId, imports.map((i) => i.id))));
  const names = await resolvePosNames(db, ctx);
  const items = await db.select({ id: menuItems.id, name: menuItems.name }).from(menuItems).where(eq(menuItems.organizationId, ctx.organizationId));
  const itemName = new Map(items.map((i) => [i.id, i.name]));
  const byImport = new Map(imports.map((i) => [i.id, i]));

  const baseFor = (l: (typeof lines)[number]) => {
    const target = names.get(l.alias);
    if (target?.ignored || target?.modifierId) return null;
    const linkedName = target?.menuItemId ? itemName.get(target.menuItemId) : undefined;
    return { name: linkedName ?? l.rawName, linked: !!linkedName };
  };
  const menuPrefixes = posMenuPrefixes(lines.map((l) => baseFor(l)?.name).filter((n): n is string => !!n));
  const keyFor = (l: (typeof lines)[number]) => {
    const b = baseFor(l);
    if (!b || COMBO_LINE.test(b.name)) return null;
    const name = stripMenuPrefix(b.name, menuPrefixes);
    return { key: name.toLowerCase(), name, linked: b.linked };
  };

  // POS product mix exports list build lines (bread, cheese, toppings, sauces) next to the
  // items people buy. Build lines are rung at $0 or a small add-on price, so a name whose
  // average net sales per unit is under MIN_ITEM_PRICE over everything loaded is not a seller.
  const totals = new Map<string, { qty: Decimal; sales: Decimal; priced: boolean }>();
  for (const l of lines) {
    const k = keyFor(l);
    if (!k) continue;
    const t = totals.get(k.key) ?? { qty: ZERO, sales: ZERO, priced: false };
    t.qty = t.qty.plus(l.quantity);
    if (l.netSales !== null) {
      t.sales = t.sales.plus(l.netSales);
      t.priced = true;
    }
    totals.set(k.key, t);
  }
  const isBuildLine = (key: string) => {
    const t = totals.get(key);
    return !!t && t.priced && t.qty.gt(0) && t.sales.div(t.qty).lt(MIN_ITEM_PRICE);
  };

  const result = { ...empty, hasItemSales: true };
  for (const w of windows) {
    const agg = new Map<string, { name: string; qty: Decimal; sales: Decimal | null; linked: boolean }>();
    let estimated = false;
    for (const l of lines) {
      const k = keyFor(l);
      if (!k || isBuildLine(k.key)) continue;
      let share: Decimal;
      if (l.date) {
        if (l.date < w.start || l.date > w.end) continue;
        share = D(1);
      } else {
        const imp = byImport.get(l.importId)!;
        const days = overlapDays(imp, w.start, w.end);
        if (!days) continue;
        const total = daysBetweenInclusive(imp.startDate, imp.endDate);
        share = D(days).div(total);
        if (days !== total) estimated = true;
      }
      const key = k.key;
      const g = agg.get(key) ?? { name: k.name, qty: ZERO, sales: null as Decimal | null, linked: k.linked };
      g.qty = g.qty.plus(D(l.quantity).times(share));
      if (l.netSales !== null) g.sales = (g.sales ?? ZERO).plus(D(l.netSales).times(share));
      agg.set(key, g);
    }
    const top = [...agg.values()]
      .filter((g) => g.qty.gt(0))
      .sort((a, b) => b.qty.cmp(a.qty) || (b.sales ?? ZERO).cmp(a.sales ?? ZERO))
      .slice(0, 5)
      .map((g) => ({ name: g.name, quantity: g.qty.toDecimalPlaces(0).toFixed(0), netSales: g.sales?.toFixed(2) ?? null, linked: g.linked }));
    result[w.key] = top;
    if (w.key === "week") result.weekEstimated = estimated;
  }
  return result;
}
