import Decimal from "decimal.js";

/**
 * All money and quantity math in OpsPlated goes through Decimal.
 * Never use JavaScript floating-point numbers for accounting values.
 */
Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };
export type DecimalInput = Decimal.Value;

export const ZERO = new Decimal(0);

export function D(value: DecimalInput): Decimal {
  return new Decimal(value);
}

/** Parse a user- or document-supplied amount. Returns null instead of guessing. */
export function parseAmount(raw: unknown): Decimal | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Decimal) return raw;
  if (typeof raw === "number") return Number.isFinite(raw) ? new Decimal(raw) : null;
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (s === "") return null;
  // Accounting negatives: (12.50) -> -12.50 ; trailing minus 12.50- -> -12.50
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  s = s.replace(/[$,\s]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return null;
  const d = new Decimal(s);
  return negative ? d.negated() : d;
}

export function sum(values: Iterable<DecimalInput>): Decimal {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}

export function round2(value: DecimalInput): Decimal {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** numerator / denominator * 100, or null when the denominator is not positive. */
export function percentOf(numerator: DecimalInput, denominator: DecimalInput): Decimal | null {
  const den = new Decimal(denominator);
  if (den.lte(0)) return null;
  return new Decimal(numerator).div(den).times(100);
}

export function formatUsd(value: DecimalInput): string {
  const d = round2(value);
  const neg = d.isNeg();
  const [whole, frac] = d.abs().toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${grouped}.${frac}`;
}
