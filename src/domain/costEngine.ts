import { D, Decimal, DecimalInput, ZERO, percentOf, sum } from "./money";

/**
 * Cost engine: the mandatory definitions from spec section 7.
 * Every function returns a value plus a status and warnings, so the UI
 * can never show a number without its completeness and its label.
 */

export type MetricKind = "purchasing" | "actual" | "theoretical" | "estimated";
export type MetricStatus = "ok" | "partial" | "suppressed";

export interface Metric {
  kind: MetricKind;
  value: Decimal | null;
  status: MetricStatus;
  warnings: string[];
}

function suppressed(kind: MetricKind, ...warnings: string[]): Metric {
  return { kind, value: null, status: "suppressed", warnings };
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export const SPEND_CATEGORIES = [
  "food",
  "beverage",
  "packaging",
  "cleaning",
  "equipment",
  "other",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

export interface CategorizedAmount {
  category: SpendCategory;
  amount: DecimalInput;
}

export interface CogsScope {
  /** Categories counted in "food" purchases. Default: food only. */
  categories: SpendCategory[];
}

export const DEFAULT_COGS_SCOPE: CogsScope = { categories: ["food"] };

/**
 * Net food purchases = approved food invoice amounts − applicable credits
 * + configured allocable costs (freight, tax share). Credits are entered as
 * positive amounts and subtracted here.
 */
export function netPurchases(input: {
  approvedLines: CategorizedAmount[];
  credits: CategorizedAmount[];
  allocatedCosts?: CategorizedAmount[];
  scope?: CogsScope;
}): Decimal {
  const scope = input.scope ?? DEFAULT_COGS_SCOPE;
  const inScope = (c: CategorizedAmount) => scope.categories.includes(c.category);
  const lines = sum(input.approvedLines.filter(inScope).map((l) => l.amount));
  const credits = sum(input.credits.filter(inScope).map((c) => D(c.amount).abs()));
  const alloc = sum((input.allocatedCosts ?? []).filter(inScope).map((a) => a.amount));
  return lines.minus(credits).plus(alloc);
}

// ---------------------------------------------------------------------------
// Purchasing ratio (NOT food cost)
// ---------------------------------------------------------------------------

export interface PeriodTotals {
  purchases: DecimalInput;
  sales: DecimalInput;
  /** Every expected sales report for the period is present and approved. */
  salesComplete: boolean;
  /** Every expected invoice for the period is present and approved. */
  purchasesComplete: boolean;
  /** Period only partly overlaps the selected range or is still in progress. */
  partial?: boolean;
}

export function purchasingRatio(p: PeriodTotals): Metric {
  const sales = D(p.sales);
  if (sales.lte(0)) return suppressed("purchasing", "Net food sales are zero or missing for this period.");
  if (!p.salesComplete) return suppressed("purchasing", "Sales reports are incomplete for this period.");
  const warnings: string[] = [];
  if (!p.purchasesComplete) warnings.push("Some invoices for this period may be missing or unapproved.");
  if (p.partial) warnings.push("Partial period: totals cover only part of the range.");
  return {
    kind: "purchasing",
    value: percentOf(p.purchases, sales),
    status: warnings.length ? "partial" : "ok",
    warnings,
  };
}

/**
 * Rolling purchasing ratio over the last `window` periods ending at each index.
 * Computed as sum(purchases) / sum(sales) — never an average of percentages.
 */
export function rollingPurchasingRatio(periods: PeriodTotals[], window: number): Metric[] {
  if (!Number.isInteger(window) || window < 1) throw new Error("window must be a positive integer");
  return periods.map((_, end) => {
    if (end + 1 < window) {
      return suppressed("purchasing", `Needs ${window} weeks of data; only ${end + 1} available.`);
    }
    const slice = periods.slice(end + 1 - window, end + 1);
    return purchasingRatio({
      purchases: sum(slice.map((s) => s.purchases)),
      sales: sum(slice.map((s) => s.sales)),
      salesComplete: slice.every((s) => s.salesComplete),
      purchasesComplete: slice.every((s) => s.purchasesComplete),
      partial: slice.some((s) => s.partial),
    });
  });
}

// ---------------------------------------------------------------------------
// Actual COGS and actual food cost %
// ---------------------------------------------------------------------------

export interface InventoryBoundary {
  value: DecimalInput;
  /** A full physical count, approved, covering every active ingredient in scope. */
  verifiedComplete: boolean;
}

export interface ActualCogsInput {
  beginning: InventoryBoundary | null;
  ending: InventoryBoundary | null;
  netPurchases: DecimalInput;
  purchasesComplete: boolean;
  transfersIn?: DecimalInput;
  transfersOut?: DecimalInput;
}

/**
 * Actual COGS = verified beginning + net purchases + transfers in − transfers out
 * − verified ending. Waste is already inside this number; never subtract it again.
 */
export function actualCogs(i: ActualCogsInput): Metric {
  if (!i.beginning?.verifiedComplete)
    return suppressed("actual", "No complete verified beginning inventory count.");
  if (!i.ending?.verifiedComplete)
    return suppressed("actual", "No complete verified ending inventory count.");
  if (!i.purchasesComplete)
    return suppressed("actual", "Invoices for this period are incomplete.");
  const value = D(i.beginning.value)
    .plus(i.netPurchases)
    .plus(i.transfersIn ?? 0)
    .minus(i.transfersOut ?? 0)
    .minus(i.ending.value);
  return { kind: "actual", value, status: "ok", warnings: [] };
}

export function actualFoodCostPercent(cogs: Metric, netFoodSales: DecimalInput, salesComplete: boolean): Metric {
  if (cogs.kind !== "actual" || cogs.value === null) return suppressed("actual", ...cogs.warnings);
  if (D(netFoodSales).lte(0)) return suppressed("actual", "Net food sales are zero or missing.");
  if (!salesComplete) return suppressed("actual", "Sales reports are incomplete for this period.");
  return { kind: "actual", value: percentOf(cogs.value, netFoodSales), status: "ok", warnings: [] };
}

// ---------------------------------------------------------------------------
// Theoretical usage
// ---------------------------------------------------------------------------

export interface RecipeLine {
  ingredientId: string;
  /** Quantity in the ingredient's base unit per one recipe yield. */
  quantity: DecimalInput;
  /** Usable fraction after trim, 0 < trimYield <= 1. Default 1. */
  trimYield?: DecimalInput;
}

export interface Recipe {
  menuItemId: string;
  /** How many sellable portions one batch of these lines makes. Default 1. */
  yieldQuantity?: DecimalInput;
  lines: RecipeLine[];
}

export interface ItemSale {
  menuItemId: string;
  quantity: DecimalInput;
}

export interface TheoreticalUsageResult {
  usageByIngredient: Map<string, Decimal>;
  mappedQuantity: Decimal;
  unmappedQuantity: Decimal;
  unmappedItems: string[];
  /** Share of units sold that have a recipe, 0–100. */
  coveragePercent: Decimal | null;
}

export function theoreticalUsage(sales: ItemSale[], recipes: Recipe[]): TheoreticalUsageResult {
  const byItem = new Map(recipes.map((r) => [r.menuItemId, r]));
  const usage = new Map<string, Decimal>();
  let mapped = ZERO;
  let unmapped = ZERO;
  const unmappedItems = new Set<string>();
  for (const s of sales) {
    const qty = D(s.quantity);
    const recipe = byItem.get(s.menuItemId);
    if (!recipe) {
      unmapped = unmapped.plus(qty.abs());
      unmappedItems.add(s.menuItemId);
      continue;
    }
    mapped = mapped.plus(qty.abs());
    const yieldQty = D(recipe.yieldQuantity ?? 1);
    if (yieldQty.lte(0)) throw new Error(`Recipe for ${recipe.menuItemId} has a non-positive yield`);
    for (const line of recipe.lines) {
      const trim = D(line.trimYield ?? 1);
      if (trim.lte(0) || trim.gt(1)) throw new Error(`Invalid trim yield for ${line.ingredientId}`);
      const perPortion = D(line.quantity).div(yieldQty).div(trim);
      const prev = usage.get(line.ingredientId) ?? ZERO;
      usage.set(line.ingredientId, prev.plus(perPortion.times(qty)));
    }
  }
  const total = mapped.plus(unmapped);
  return {
    usageByIngredient: usage,
    mappedQuantity: mapped,
    unmappedQuantity: unmapped,
    unmappedItems: [...unmappedItems],
    coveragePercent: total.gt(0) ? mapped.div(total).times(100) : null,
  };
}

// ---------------------------------------------------------------------------
// Virtual inventory and count variance
// ---------------------------------------------------------------------------

export interface VirtualInventoryInput {
  lastVerifiedQuantity: DecimalInput | null;
  received: DecimalInput;
  transfersIn?: DecimalInput;
  transfersOut?: DecimalInput;
  /** null = usage unknown (no item-level sales or recipe). Never treated as zero. */
  theoreticalUsage: DecimalInput | null;
  waste?: DecimalInput;
  /** Signed, approved adjustments. */
  adjustments?: DecimalInput;
}

export interface VirtualInventoryResult {
  expectedQuantity: Decimal | null;
  status: "ok" | "incomplete" | "negative";
  warnings: string[];
}

export function virtualInventory(i: VirtualInventoryInput): VirtualInventoryResult {
  if (i.lastVerifiedQuantity === null)
    return { expectedQuantity: null, status: "incomplete", warnings: ["Never counted. Count this item to start tracking."] };
  if (i.theoreticalUsage === null)
    return {
      expectedQuantity: null,
      status: "incomplete",
      warnings: ["Usage unknown: missing item-level sales or recipe mapping."],
    };
  const q = D(i.lastVerifiedQuantity)
    .plus(i.received)
    .plus(i.transfersIn ?? 0)
    .minus(i.transfersOut ?? 0)
    .minus(i.theoreticalUsage)
    .minus(i.waste ?? 0)
    .plus(i.adjustments ?? 0);
  if (q.isNeg())
    return {
      expectedQuantity: q,
      status: "negative",
      warnings: ["Expected quantity is negative. Check recent counts, unit conversions and recipe mappings."],
    };
  return { expectedQuantity: q, status: "ok", warnings: [] };
}

export function countVariance(physical: DecimalInput, expected: DecimalInput, unitCost: DecimalInput) {
  const quantity = D(physical).minus(expected);
  return { quantity, cost: quantity.times(unitCost) };
}

// ---------------------------------------------------------------------------
// Moving weighted-average cost
// ---------------------------------------------------------------------------

export interface WacState {
  quantity: Decimal;
  unitCost: Decimal | null;
}

/** Apply a receipt to a moving weighted-average cost. Flags invalid state instead of guessing. */
export function applyReceiptToWac(state: WacState, qty: DecimalInput, unitCost: DecimalInput): WacState & { warning?: string } {
  const q = D(qty);
  const c = D(unitCost);
  if (q.lte(0)) return { ...state, warning: "Receipt quantity must be positive." };
  if (state.quantity.lte(0) || state.unitCost === null) {
    return {
      quantity: state.quantity.plus(q),
      unitCost: c,
      warning: state.quantity.isNeg() ? "Stock was negative before this receipt; reconcile with a count." : undefined,
    };
  }
  const newQty = state.quantity.plus(q);
  const value = state.quantity.times(state.unitCost).plus(q.times(c));
  return { quantity: newQty, unitCost: value.div(newQty) };
}

// ---------------------------------------------------------------------------
// Prime cost
// ---------------------------------------------------------------------------

export interface PrimeCostInput {
  cogs: Metric;
  labor: { amount: DecimalInput; source: "payroll" | "time_entries" | "scheduled"; includesEmployerTaxes: boolean } | null;
  netSales: DecimalInput;
}

export function primeCost(i: PrimeCostInput): Metric & { amount: Decimal | null } {
  if (i.cogs.value === null || i.labor === null) {
    return { ...suppressed("estimated", "Prime cost needs both COGS and labor."), amount: null };
  }
  const estimated = i.cogs.kind !== "actual" || i.labor.source === "scheduled";
  const warnings: string[] = [];
  if (i.labor.source === "scheduled") warnings.push("Labor is from the schedule, not actual payroll.");
  if (!i.labor.includesEmployerTaxes) warnings.push("Labor excludes employer taxes and benefits.");
  if (i.cogs.kind !== "actual") warnings.push(`COGS is ${i.cogs.kind}, not actual.`);
  const amount = D(i.cogs.value).plus(i.labor.amount);
  const pct = percentOf(amount, i.netSales);
  if (pct === null) return { ...suppressed(estimated ? "estimated" : "actual", "Net sales are zero or missing."), amount };
  return { kind: estimated ? "estimated" : "actual", value: pct, status: "ok", warnings, amount };
}
