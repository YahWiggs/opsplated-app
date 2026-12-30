import { D, Decimal, ZERO } from "@/domain/money";

/**
 * Tip splitting. Shares are whole cents and always add up to the pool exactly:
 * each person gets their proportional amount rounded down to the cent, and the
 * leftover cents go to the largest remainders (ties by list order).
 */

export type SplitMethod = "hours" | "even" | "custom";

export interface SplitInput {
  staffId: string;
  hours?: Decimal.Value | null;
  amount?: Decimal.Value | null;
}

export interface SplitResult {
  staffId: string;
  hours: Decimal | null;
  amount: Decimal;
}

export class TipSplitError extends Error {}

export function splitTips(total: Decimal.Value, method: SplitMethod, people: SplitInput[]): SplitResult[] {
  const pot = D(total);
  if (pot.isNeg()) throw new TipSplitError("Tips cannot be negative.");
  if (!pot.eq(pot.toDecimalPlaces(2))) throw new TipSplitError("Enter tips in dollars and cents.");
  if (!people.length) throw new TipSplitError("Pick at least one person to share the tips.");
  const ids = new Set(people.map((p) => p.staffId));
  if (ids.size !== people.length) throw new TipSplitError("Each person can appear only once.");

  if (method === "custom") {
    const out = people.map((p) => {
      const a = D(p.amount ?? 0);
      if (a.isNeg()) throw new TipSplitError("A share cannot be negative.");
      if (!a.eq(a.toDecimalPlaces(2))) throw new TipSplitError("Enter shares in dollars and cents.");
      return { staffId: p.staffId, hours: p.hours === null || p.hours === undefined || p.hours === "" ? null : D(p.hours), amount: a };
    });
    const sum = out.reduce((s, r) => s.plus(r.amount), ZERO);
    if (!sum.eq(pot)) throw new TipSplitError(`The shares add up to $${sum.toFixed(2)}, but the tips are $${pot.toFixed(2)}.`);
    return out;
  }

  const weights = people.map((p) => {
    if (method === "even") return D(1);
    const h = D(p.hours ?? 0);
    if (h.isNeg()) throw new TipSplitError("Hours cannot be negative.");
    return h;
  });
  const totalWeight = weights.reduce((s, w) => s.plus(w), ZERO);
  if (totalWeight.lte(0)) throw new TipSplitError("Enter hours for at least one person, or split evenly.");

  const cents = pot.times(100);
  const exact = weights.map((w) => cents.times(w).div(totalWeight));
  const floors = exact.map((e) => e.floor());
  let left = cents.minus(floors.reduce((s, f) => s.plus(f), ZERO)).toNumber();
  const order = exact.map((e, i) => ({ i, rem: e.minus(floors[i]) })).sort((a, b) => b.rem.comparedTo(a.rem) || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    floors[o.i] = floors[o.i].plus(1);
    left--;
  }
  return people.map((p, i) => ({
    staffId: p.staffId,
    hours: method === "hours" ? weights[i] : p.hours === null || p.hours === undefined || p.hours === "" ? null : D(p.hours),
    amount: floors[i].div(100),
  }));
}
