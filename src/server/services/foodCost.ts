import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { countSessions, ingredients, invoices, itemSalesImports, itemSalesLines, locations, menuItems, modifierLines, modifiers, purchasePostings, salesPeriods } from "@/db/schema";
import { actualCogs, actualFoodCostPercent, Metric, purchasingRatio, SpendCategory } from "@/domain/costEngine";
import { scopedValue } from "@/domain/inventory/ledger";
import { costUsage, ItemSaleRow, theoreticalUsageFromSales } from "@/domain/inventory/recipes";
import { Decimal, percentOf, ZERO } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { closedDays } from "./closures";
import { loadRecipeBook, currentUnitCosts, resolvePosNames } from "./recipes";
import { PENDING_STATUSES } from "./reports";

/**
 * Food cost between two physical counts (spec section 7).
 * Actual food cost appears only when both counts are complete and verified, every invoice
 * in the period is posted, and sales cover every day. Theoretical cost always shows its
 * recipe coverage and is labeled partial when anything is missing.
 */

export interface SerializedMetric {
  value: string | null;
  status: Metric["status"];
  warnings: string[];
}
const ser = (m: Metric): SerializedMetric => ({ value: m.value?.toFixed(2) ?? null, status: m.status, warnings: m.warnings });

export async function listBoundaryCounts(db: DbOrTx, ctx: LocationContext) {
  return db
    .select()
    .from(countSessions)
    .where(and(eq(countSessions.locationId, ctx.locationId), eq(countSessions.status, "approved"), inArray(countSessions.type, ["opening", "full"])))
    .orderBy(asc(countSessions.asOf));
}

export interface FoodCostPeriod {
  beginCount: { id: string; businessDate: string; complete: boolean; value: string };
  endCount: { id: string; businessDate: string; complete: boolean; value: string };
  start: string;
  end: string;
  netPurchases: string;
  pendingInvoices: number;
  netSales: string | null;
  missingSalesDates: string[];
  misalignedWeeklyReports: number;
  cogs: SerializedMetric;
  actualPercent: SerializedMetric;
  purchasingPercent: SerializedMetric;
  theoretical: {
    cogs: string | null;
    percent: string | null;
    status: "ok" | "partial" | "suppressed";
    coveragePercent: string | null;
    unmappedNames: string[];
    noRecipeItems: string[];
    missingCostIngredients: string[];
    missingItemSalesDates: string[];
    warnings: string[];
  };
  /** Actual − theoretical, in percentage points. Only when both are complete. */
  variancePoints: string | null;
}

/** All consecutive boundary-count periods, newest first. */
export async function foodCostPeriods(db: DbOrTx, ctx: LocationContext): Promise<FoodCostPeriod[]> {
  requirePermission(ctx, "reports:read");
  const counts = await listBoundaryCounts(db, ctx);
  const out: FoodCostPeriod[] = [];
  for (let i = 1; i < counts.length; i++) out.push(await foodCostBetween(db, ctx, counts[i - 1].id, counts[i].id));
  return out.reverse();
}

export async function foodCostBetween(db: DbOrTx, ctx: LocationContext, beginId: string, endId: string): Promise<FoodCostPeriod> {
  requirePermission(ctx, "reports:read");
  const counts = await listBoundaryCounts(db, ctx);
  const begin = counts.find((c) => c.id === beginId);
  const end = counts.find((c) => c.id === endId);
  if (!begin || !end) throw new AppError("not_found", "Count not found.");
  if (end.businessDate <= begin.businessDate) throw new AppError("bad_request", "The ending count must be after the beginning count.");

  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const scope = loc.cogsCategories as SpendCategory[];
  const start = addDays(begin.businessDate, 1);
  const last = end.businessDate;

  // Purchases
  const postings = await db
    .select({ amount: purchasePostings.amount, category: purchasePostings.category })
    .from(purchasePostings)
    .where(and(eq(purchasePostings.locationId, ctx.locationId), gte(purchasePostings.businessDate, start), lte(purchasePostings.businessDate, last)));
  const netPurchases = postings.filter((p) => scope.includes(p.category)).reduce((s, p) => s.plus(p.amount), ZERO);
  const pending = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.locationId, ctx.locationId), inArray(invoices.status, [...PENDING_STATUSES]), gte(invoices.deliveryDate, start), lte(invoices.deliveryDate, last)));

  // Sales (weekly reports must sit fully inside the period; they are never split).
  const periods = await db
    .select()
    .from(salesPeriods)
    .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, last), gte(salesPeriods.endDate, start)));
  let sales: Decimal | null = ZERO;
  let misaligned = 0;
  const covered = new Set<string>();
  for (const p of periods) {
    if (p.startDate < start || p.endDate > last) {
      misaligned++;
      continue;
    }
    const food = p.netFoodSales;
    const bev = p.netBeverageSales;
    if (food === null || (scope.includes("beverage") && bev === null)) sales = null;
    else if (sales) sales = sales.plus(food).plus(scope.includes("beverage") ? bev! : 0);
    for (let d = p.startDate; d <= p.endDate; d = addDays(d, 1)) covered.add(d);
  }
  const closed = await closedDays(db, ctx, start, last);
  const missing: string[] = [];
  for (let d = start; d <= last; d = addDays(d, 1)) if (!covered.has(d) && !closed.has(d)) missing.push(d);
  const salesComplete = sales !== null && missing.length === 0 && misaligned === 0;

  // Actual
  const beginValue = scopedValue(begin.valuation ?? {}, scope);
  const endValue = scopedValue(end.valuation ?? {}, scope);
  const cogs = actualCogs({
    beginning: { value: beginValue, verifiedComplete: begin.complete },
    ending: { value: endValue, verifiedComplete: end.complete },
    netPurchases,
    purchasesComplete: pending.length === 0,
  });
  const actualPct = actualFoodCostPercent(cogs, sales ?? 0, salesComplete);
  const purchasing = purchasingRatio({ purchases: netPurchases, sales: sales ?? ZERO, salesComplete, purchasesComplete: pending.length === 0, partial: false });

  // Theoretical
  const theoretical = await theoreticalFor(db, ctx, start, last, scope, closed, { instant: end.asOf, date: end.businessDate });
  const theoPct = theoretical.cogs && sales && sales.gt(0) ? percentOf(theoretical.cogs, sales) : null;
  const theoStatus: "ok" | "partial" | "suppressed" = theoretical.cogs === null ? "suppressed" : theoretical.complete && salesComplete ? "ok" : "partial";
  const variance = actualPct.status === "ok" && theoStatus === "ok" && actualPct.value && theoPct ? actualPct.value.minus(theoPct) : null;

  return {
    beginCount: { id: begin.id, businessDate: begin.businessDate, complete: begin.complete, value: beginValue.toFixed(2) },
    endCount: { id: end.id, businessDate: end.businessDate, complete: end.complete, value: endValue.toFixed(2) },
    start,
    end: last,
    netPurchases: netPurchases.toFixed(2),
    pendingInvoices: pending.length,
    netSales: sales?.toFixed(2) ?? null,
    missingSalesDates: missing,
    misalignedWeeklyReports: misaligned,
    cogs: ser(cogs),
    actualPercent: ser(actualPct),
    purchasingPercent: ser(purchasing),
    theoretical: {
      cogs: theoretical.cogs?.toFixed(2) ?? null,
      percent: theoPct?.toFixed(2) ?? null,
      status: theoStatus,
      coveragePercent: theoretical.coverage?.toFixed(1) ?? null,
      unmappedNames: theoretical.unmappedNames,
      noRecipeItems: theoretical.noRecipeItems,
      missingCostIngredients: theoretical.missingCost,
      missingItemSalesDates: theoretical.missingDates,
      warnings: theoretical.warnings,
    },
    variancePoints: variance?.toFixed(2) ?? null,
  };
}

async function theoreticalFor(db: DbOrTx, ctx: LocationContext, start: string, last: string, scope: string[], closed: Map<string, string>, costAt: { instant: Date; date: string }) {
  const imports = await db
    .select()
    .from(itemSalesImports)
    .where(and(eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.active, true), lte(itemSalesImports.startDate, last), gte(itemSalesImports.endDate, start)));
  const warnings: string[] = [];
  const usable = imports.filter((i) => i.startDate >= start && i.endDate <= last);
  if (usable.length < imports.length) warnings.push("An item sales import runs past the count dates, so it was left out. Import item sales by day to line up with counts.");
  const covered = new Set<string>();
  for (const i of usable) for (let d = i.startDate; d <= i.endDate; d = addDays(d, 1)) covered.add(d);
  const missingDates: string[] = [];
  for (let d = start; d <= last; d = addDays(d, 1)) if (!covered.has(d) && !closed.has(d)) missingDates.push(d);
  if (!usable.length) return { cogs: null, complete: false, coverage: null, unmappedNames: [], noRecipeItems: [], missingCost: [], missingDates, warnings: ["No item-level sales for this period, so theoretical cost cannot be estimated."] };

  const lines = await db.select().from(itemSalesLines).where(inArray(itemSalesLines.importId, usable.map((i) => i.id)));
  const importEnd = new Map(usable.map((i) => [i.id, i.endDate]));
  const names = await resolvePosNames(db, ctx);
  const rows: ItemSaleRow[] = [];
  for (const l of lines) {
    const t = names.get(l.alias);
    if (t?.ignored) continue;
    rows.push({
      businessDate: l.businessDate ?? importEnd.get(l.importId)!,
      menuItemId: t?.menuItemId ?? null,
      modifierId: t?.modifierId ?? null,
      rawName: l.rawName,
      quantity: l.quantity,
      preparedVoids: l.preparedVoids,
    });
  }
  const book = await loadRecipeBook(db, ctx);
  const items = await db.select({ id: menuItems.id, recipeId: menuItems.recipeId }).from(menuItems).where(eq(menuItems.organizationId, ctx.organizationId));
  const mods = await db.select().from(modifiers).where(eq(modifiers.organizationId, ctx.organizationId));
  const mlines = mods.length ? await db.select().from(modifierLines).where(inArray(modifierLines.modifierId, mods.map((m) => m.id))) : [];
  const r = theoreticalUsageFromSales(
    rows,
    book,
    new Map(items.map((i) => [i.id, i])),
    new Map(mods.map((m) => [m.id, { id: m.id, lines: mlines.filter((l) => l.modifierId === m.id) }])),
  );
  const ingCats = await db.select({ id: ingredients.id, name: ingredients.name, category: ingredients.category }).from(ingredients).where(eq(ingredients.organizationId, ctx.organizationId));
  const catOf = new Map(ingCats.map((i) => [i.id, i]));
  const costs = await currentUnitCosts(db, ctx, costAt);
  const costed = costUsage(r.usage, costs, (id) => scope.includes(catOf.get(id)?.category ?? ""));
  warnings.push(...r.errors);
  return {
    cogs: costed.value,
    complete: r.complete && costed.complete && missingDates.length === 0,
    coverage: r.coverage.percent,
    unmappedNames: r.unmappedNames,
    noRecipeItems: r.noRecipeItems,
    missingCost: costed.missingCost.map((id) => catOf.get(id)?.name ?? id),
    missingDates,
    warnings,
  };
}

/** Value of an approved count in the location's COGS scope (for display). */
export function countScopeValue(valuation: Record<string, string> | null, scope: string[]) {
  return scopedValue(valuation ?? {}, scope).toFixed(2);
}

