import { D, Decimal, ZERO } from "../money";
import type { SpendCategory } from "../costEngine";

/**
 * Spread an invoice-level amount (tax, freight, discount) across categories in
 * proportion to their line totals. Results are rounded to cents and the
 * rounding remainder goes to the largest category, so the parts always add
 * up to exactly the original amount.
 */
export function allocateProportionally(
  amount: Decimal.Value,
  weights: Partial<Record<SpendCategory, Decimal.Value>>,
): Partial<Record<SpendCategory, Decimal>> {
  const total = D(amount);
  const entries = (Object.entries(weights) as [SpendCategory, Decimal.Value][])
    .map(([c, w]) => [c, D(w).abs()] as const)
    .filter(([, w]) => w.gt(0));
  if (total.isZero()) return {};
  const weightSum = entries.reduce((s, [, w]) => s.plus(w), ZERO);
  if (weightSum.isZero()) return { other: total };

  const out: Partial<Record<SpendCategory, Decimal>> = {};
  let allocated = ZERO;
  for (const [c, w] of entries) {
    const share = total.times(w).div(weightSum).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    out[c] = share;
    allocated = allocated.plus(share);
  }
  const remainder = total.minus(allocated);
  if (!remainder.isZero()) {
    const largest = entries.reduce((a, b) => (b[1].gt(a[1]) ? b : a))[0];
    out[largest] = out[largest]!.plus(remainder);
  }
  return out;
}
