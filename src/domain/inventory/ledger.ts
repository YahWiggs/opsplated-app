import { applyReceiptToWac } from "../costEngine";
import { D, Decimal, DecimalInput, ZERO } from "../money";
import { IngredientUnits, toBase } from "./units";

/**
 * Inventory ledger replay (spec sections 7 and 8).
 * Movements are immutable; a physical count sets the known quantity at its as-of time.
 * Replaying the same events always gives the same on-hand quantity and moving
 * weighted-average cost, so back-dated corrections are handled by replaying.
 */

export type MovementType = "receipt" | "return" | "transfer_in" | "transfer_out" | "waste" | "adjustment" | "reversal";

export interface MovementEvent {
  kind: "movement";
  ingredientId: string;
  /** ISO timestamp. */
  at: string;
  type: MovementType;
  /** Signed quantity in base units. Receipts are positive. */
  quantity: DecimalInput;
  /** Cost per base unit for receipts (and for reversals of receipts); ignored otherwise. */
  unitCost?: DecimalInput | null;
  /** Tie-breaker for events at the same instant: insertion order (e.g. created_at). */
  seq?: string | number;
}

export interface CountEvent {
  kind: "count";
  ingredientId: string;
  at: string;
  /** Physical quantity in base units. */
  quantity: DecimalInput;
}

export type LedgerEvent = MovementEvent | CountEvent;

export interface IngredientState {
  quantity: Decimal;
  /** Moving weighted-average cost per base unit; null until the first costed receipt. */
  unitCost: Decimal | null;
  lastCountAt: string | null;
  /** True once a count has established the quantity. Before that, quantity only reflects receipts. */
  verified: boolean;
  warnings: string[];
}

function fresh(): IngredientState {
  return { quantity: ZERO, unitCost: null, lastCountAt: null, verified: false, warnings: [] };
}

/**
 * Order: by time; at the same instant movements come before counts, so a count
 * taken "as of" a moment includes everything received up to that moment.
 */
export function sortEvents<T extends LedgerEvent>(events: T[]): T[] {
  const seq = (e: LedgerEvent) => (e.kind === "movement" && e.seq !== undefined ? String(e.seq) : "");
  return [...events].sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === "movement" ? -1 : 1;
    const sa = seq(a);
    const sb = seq(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
}

/** Replay every event up to and including `until` (ISO). */
export function replay(events: LedgerEvent[], until?: string): Map<string, IngredientState> {
  const state = new Map<string, IngredientState>();
  for (const e of sortEvents(events)) {
    if (until && e.at > until) break;
    const s = state.get(e.ingredientId) ?? fresh();
    if (e.kind === "count") {
      s.quantity = D(e.quantity);
      s.lastCountAt = e.at;
      s.verified = true;
    } else {
      const q = D(e.quantity);
      if (e.type === "receipt" && q.gt(0) && e.unitCost !== null && e.unitCost !== undefined) {
        const next = applyReceiptToWac({ quantity: s.quantity, unitCost: s.unitCost }, q, e.unitCost);
        s.quantity = next.quantity;
        s.unitCost = next.unitCost;
        if (next.warning) s.warnings.push(next.warning);
      } else if (e.type === "reversal" && q.isNeg() && e.unitCost !== null && e.unitCost !== undefined && s.unitCost !== null) {
        // Undo a receipt: remove its value as well as its quantity, so a corrected
        // invoice does not leave its old price in the average cost.
        const remaining = s.quantity.plus(q);
        if (remaining.gt(0) && s.quantity.gt(0)) {
          const value = s.quantity.times(s.unitCost).plus(q.times(e.unitCost));
          s.unitCost = value.gt(0) ? value.div(remaining) : s.unitCost;
        }
        s.quantity = remaining;
      } else {
        s.quantity = s.quantity.plus(q);
      }
    }
    state.set(e.ingredientId, s);
  }
  return state;
}

// ---------------------------------------------------------------------------
// Count sheets
// ---------------------------------------------------------------------------

export interface CountEntry {
  /** Unopened cases. */
  cases?: DecimalInput | null;
  /** Base units per case (snapshot of the pack conversion). */
  caseSizeBase?: DecimalInput | null;
  /** Loose or partial amount, in partialUnit. */
  partialQuantity?: DecimalInput | null;
  partialUnit?: string | null;
  /** Container weight to subtract from a weighed partial, in partialUnit. */
  tare?: DecimalInput | null;
}

export type CountTotal = { status: "missing" } | { status: "counted"; quantity: Decimal } | { status: "error"; error: string };

/**
 * Total a count line in base units. Blank everywhere means "not counted" (missing);
 * an explicit 0 means counted and none on hand. The two are never confused.
 */
export function totalCount(e: CountEntry, ing: IngredientUnits): CountTotal {
  const hasCases = e.cases !== null && e.cases !== undefined && e.cases !== "";
  const hasPartial = e.partialQuantity !== null && e.partialQuantity !== undefined && e.partialQuantity !== "";
  if (!hasCases && !hasPartial) return { status: "missing" };
  let total = ZERO;
  if (hasCases) {
    const cases = D(e.cases!);
    if (cases.isNeg()) return { status: "error", error: "Cases cannot be negative." };
    if (!cases.isZero()) {
      if (e.caseSizeBase === null || e.caseSizeBase === undefined || D(e.caseSizeBase).lte(0))
        return { status: "error", error: "Case size is unknown. Count loose units instead, or set the pack size." };
      total = total.plus(cases.times(e.caseSizeBase));
    }
  }
  if (hasPartial) {
    const unit = e.partialUnit || ing.baseUnit;
    const gross = D(e.partialQuantity!);
    const net = gross.minus(e.tare ?? 0);
    if (net.isNeg()) return { status: "error", error: "Tare is more than the weighed amount." };
    const base = toBase(net, unit, ing);
    if (!base.ok) return { status: "error", error: base.error };
    total = total.plus(base.value);
  }
  return { status: "counted", quantity: total };
}

export interface CountValuationLine {
  ingredientId: string;
  category: string;
  quantity: Decimal | null;
  unitCost: Decimal | null;
}

export interface CountValuation {
  byCategory: Record<string, Decimal>;
  total: Decimal;
  missingCount: string[];
  missingCost: string[];
}

/** Value a count. Missing counts and missing costs are reported, never treated as zero. */
export function valueCount(lines: CountValuationLine[]): CountValuation {
  const byCategory: Record<string, Decimal> = {};
  let total = ZERO;
  const missingCount: string[] = [];
  const missingCost: string[] = [];
  for (const l of lines) {
    if (l.quantity === null) {
      missingCount.push(l.ingredientId);
      continue;
    }
    if (l.quantity.isZero()) continue;
    if (l.unitCost === null) {
      missingCost.push(l.ingredientId);
      continue;
    }
    const v = l.quantity.times(l.unitCost);
    byCategory[l.category] = (byCategory[l.category] ?? ZERO).plus(v);
    total = total.plus(v);
  }
  return { byCategory, total, missingCount, missingCost };
}

/** Sum a category valuation for the configured COGS scope. */
export function scopedValue(byCategory: Record<string, DecimalInput>, scope: string[]): Decimal {
  let v = ZERO;
  for (const c of scope) if (byCategory[c] !== undefined) v = v.plus(byCategory[c]);
  return v;
}
