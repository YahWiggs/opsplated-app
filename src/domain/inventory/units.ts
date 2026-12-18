import { D, Decimal, DecimalInput } from "../money";

/**
 * Units and conversions (spec section 8).
 * Every ingredient is stored in one canonical base unit: grams, millilitres or each.
 * Mass and volume are never converted into each other without an ingredient-specific
 * density, and counts are never converted to weight without a known weight per each.
 */

export const BASE_UNITS = ["g", "ml", "each"] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];
export type Dimension = "mass" | "volume" | "count";

const BASE_OF: Record<Dimension, BaseUnit> = { mass: "g", volume: "ml", count: "each" };
const DIMENSION_OF_BASE: Record<BaseUnit, Dimension> = { g: "mass", ml: "volume", each: "count" };

/** Exact factors to the base unit of each dimension (US customary volumes). */
const FACTORS: Record<string, { dim: Dimension; factor: string }> = {
  g: { dim: "mass", factor: "1" },
  kg: { dim: "mass", factor: "1000" },
  mg: { dim: "mass", factor: "0.001" },
  oz: { dim: "mass", factor: "28.349523125" },
  lb: { dim: "mass", factor: "453.59237" },
  ml: { dim: "volume", factor: "1" },
  l: { dim: "volume", factor: "1000" },
  tsp: { dim: "volume", factor: "4.92892159375" },
  tbsp: { dim: "volume", factor: "14.78676478125" },
  "fl oz": { dim: "volume", factor: "29.5735295625" },
  cup: { dim: "volume", factor: "236.5882365" },
  pt: { dim: "volume", factor: "473.176473" },
  qt: { dim: "volume", factor: "946.352946" },
  gal: { dim: "volume", factor: "3785.411784" },
  each: { dim: "count", factor: "1" },
  dz: { dim: "count", factor: "12" },
};

const SYNONYMS: Record<string, string> = {
  gram: "g", grams: "g", gr: "g", gm: "g",
  kilogram: "kg", kilograms: "kg", kgs: "kg",
  ounce: "oz", ounces: "oz", "wt oz": "oz",
  pound: "lb", pounds: "lb", lbs: "lb", "#": "lb",
  milliliter: "ml", milliliters: "ml", millilitre: "ml", millilitres: "ml",
  liter: "l", liters: "l", litre: "l", litres: "l", ltr: "l", lt: "l",
  teaspoon: "tsp", teaspoons: "tsp", t: "tsp",
  tablespoon: "tbsp", tablespoons: "tbsp", tbs: "tbsp", tbl: "tbsp",
  floz: "fl oz", "fl. oz": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
  cups: "cup", c: "cup",
  pint: "pt", pints: "pt",
  quart: "qt", quarts: "qt",
  gallon: "gal", gallons: "gal", ga: "gal",
  ea: "each", ct: "each", count: "each", pc: "each", pcs: "each", piece: "each", pieces: "each", unit: "each", units: "each",
  dozen: "dz", doz: "dz",
};

/** Lower-cases and maps common spellings to a canonical unit name. Unknown units are returned trimmed and lower-cased. */
export function normalizeUnit(raw: string): string {
  const u = raw.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  return SYNONYMS[u] ?? u;
}

export function dimensionOf(unit: string): Dimension | null {
  return FACTORS[normalizeUnit(unit)]?.dim ?? null;
}

export function isKnownUnit(unit: string): boolean {
  return dimensionOf(unit) !== null;
}

export function baseUnitFor(dim: Dimension): BaseUnit {
  return BASE_OF[dim];
}

export interface IngredientUnits {
  baseUnit: BaseUnit;
  /** Grams per millilitre. Required for any mass↔volume conversion. */
  densityGPerMl?: DecimalInput | null;
  /** Grams per each. Required for any count↔mass conversion. */
  eachWeightG?: DecimalInput | null;
  /** Ingredient-specific units, e.g. { case: 24, bunch: 150 }, in base units. */
  customUnits?: Record<string, DecimalInput>;
}

export type ConversionResult = { ok: true; value: Decimal } | { ok: false; error: string };

/** Convert a quantity in any unit into the ingredient's base unit. */
export function toBase(quantity: DecimalInput, unit: string, ing: IngredientUnits): ConversionResult {
  const q = D(quantity);
  const u = normalizeUnit(unit);
  if (u === "") return { ok: false, error: "Unit is missing." };

  const custom = findCustom(u, ing.customUnits);
  if (custom !== null) return { ok: true, value: q.times(custom) };

  const f = FACTORS[u];
  if (!f) return { ok: false, error: `Unknown unit "${unit}". Add it as a custom unit for this ingredient.` };

  const inDimBase = q.times(f.factor); // g, ml or each
  const target = DIMENSION_OF_BASE[ing.baseUnit];
  if (f.dim === target) return { ok: true, value: inDimBase };

  const density = positive(ing.densityGPerMl);
  const eachG = positive(ing.eachWeightG);

  // mass <-> volume needs density
  if (f.dim === "volume" && target === "mass") {
    return density ? { ok: true, value: inDimBase.times(density) } : needs("a density (g per ml)", unit, ing.baseUnit);
  }
  if (f.dim === "mass" && target === "volume") {
    return density ? { ok: true, value: inDimBase.div(density) } : needs("a density (g per ml)", unit, ing.baseUnit);
  }
  // count <-> mass needs weight per each
  if (f.dim === "count" && target === "mass") {
    return eachG ? { ok: true, value: inDimBase.times(eachG) } : needs("a weight per each", unit, ing.baseUnit);
  }
  if (f.dim === "mass" && target === "count") {
    return eachG ? { ok: true, value: inDimBase.div(eachG) } : needs("a weight per each", unit, ing.baseUnit);
  }
  // count <-> volume: both density and weight per each
  if (f.dim === "count" && target === "volume") {
    return eachG && density
      ? { ok: true, value: inDimBase.times(eachG).div(density) }
      : needs("a weight per each and a density", unit, ing.baseUnit);
  }
  if (f.dim === "volume" && target === "count") {
    return eachG && density
      ? { ok: true, value: inDimBase.times(density).div(eachG) }
      : needs("a weight per each and a density", unit, ing.baseUnit);
  }
  return { ok: false, error: `Cannot convert ${unit} to ${ing.baseUnit}.` };
}

/** Convert a base-unit quantity into a display unit (e.g. g → lb). */
export function fromBase(baseQuantity: DecimalInput, unit: string, ing: IngredientUnits): ConversionResult {
  const one = toBase(1, unit, ing);
  if (!one.ok) return one;
  if (one.value.isZero()) return { ok: false, error: `Unit ${unit} has zero size.` };
  return { ok: true, value: D(baseQuantity).div(one.value) };
}

function findCustom(u: string, custom?: Record<string, DecimalInput>): Decimal | null {
  if (!custom) return null;
  for (const [name, qty] of Object.entries(custom)) {
    if (normalizeUnit(name) === u) {
      const d = D(qty);
      return d.gt(0) ? d : null;
    }
  }
  return null;
}

function positive(v: DecimalInput | null | undefined): Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  const d = D(v);
  return d.gt(0) ? d : null;
}

function needs(what: string, unit: string, base: BaseUnit): ConversionResult {
  return { ok: false, error: `Converting ${unit} to ${base} needs ${what} for this ingredient.` };
}

// ---------------------------------------------------------------------------
// Pack sizes
// ---------------------------------------------------------------------------

export interface ParsedPack {
  /** Inner packs per purchase unit, e.g. 4 in "4/1 gal". */
  packCount: Decimal;
  /** Size of each inner pack, e.g. 1 in "4/1 gal". */
  size: Decimal;
  unit: string;
  /** True for ranges such as "10-12 lb": the billed weight varies per delivery. */
  catchWeight: boolean;
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;

/**
 * Parse vendor pack notation: "4/1 gal", "2/6 LB", "6/#10", "50#", "1/50#", "12 ct",
 * "24/12 oz", "2x5lb", "5 GAL", "10-12 lb". Returns null when the text is not a pack size.
 */
export function parsePackSize(raw: string | null | undefined): ParsedPack | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;

  let packCount = D(1);
  let rest = s;
  const multi = new RegExp(`^${NUM}\\s*[/x×*]\\s*(.+)$`).exec(s);
  if (multi) {
    packCount = D(multi[1]);
    rest = multi[2].trim();
  }

  const range = new RegExp(`^${NUM}\\s*-\\s*${NUM}\\s*(#|[a-z][a-z .]*)$`).exec(rest);
  if (range) {
    const unit = range[3] === "#" ? "lb" : normalizeUnit(range[3]);
    const mid = D(range[1]).plus(range[2]).div(2);
    return { packCount, size: mid, unit, catchWeight: true };
  }
  const poundSign = new RegExp(`^${NUM}\\s*#$`).exec(rest);
  if (poundSign) return { packCount, size: D(poundSign[1]), unit: "lb", catchWeight: false };
  const can = /^#\s*(\d+)(?:\s*can)?$/.exec(rest);
  if (can) return { packCount, size: D(1), unit: `#${can[1]} can`, catchWeight: false };
  const sized = new RegExp(`^${NUM}\\s*([a-z][a-z .]*)$`).exec(rest);
  if (sized) return { packCount, size: D(sized[1]), unit: normalizeUnit(sized[2]), catchWeight: false };
  const bare = /^([a-z][a-z .]*)$/.exec(rest);
  if (bare && multi) return { packCount, size: D(1), unit: normalizeUnit(bare[1]), catchWeight: false };
  return null;
}

/** Base-unit quantity in one purchase unit (one case) of a pack, e.g. "2/6 LB" → 5443.10844 g. */
export function packBaseQuantity(pack: ParsedPack, ing: IngredientUnits): ConversionResult {
  const one = toBase(pack.size, pack.unit, ing);
  if (!one.ok) return one;
  return { ok: true, value: one.value.times(pack.packCount) };
}

/** Cost per base unit, or null when the base quantity is not positive. */
export function costPerBase(lineTotal: DecimalInput, baseQuantity: DecimalInput): Decimal | null {
  const q = D(baseQuantity);
  if (q.lte(0)) return null;
  return D(lineTotal).div(q);
}

/** Human-friendly display unit for a base unit. */
export function defaultDisplayUnit(base: BaseUnit): string {
  return base === "g" ? "lb" : base === "ml" ? "qt" : "each";
}

export const DISPLAY_UNITS: Record<BaseUnit, string[]> = {
  g: ["lb", "oz", "kg", "g"],
  ml: ["gal", "qt", "l", "fl oz", "cup", "ml"],
  each: ["each", "dz"],
};
