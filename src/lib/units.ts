import { BaseUnit, dimensionOf, DISPLAY_UNITS, fromBase, IngredientUnits } from "@/domain/inventory/units";
import { D } from "@/domain/money";

/** Format a base-unit quantity in the ingredient's display unit, e.g. "35.25 lb". Display only. */
export function showQty(base: string | null | undefined, ing: IngredientUnits & { displayUnit?: string | null }, digits = 2): string {
  if (base === null || base === undefined || base === "") return "—";
  const unit = ing.displayUnit || ing.baseUnit;
  const r = fromBase(base, unit, ing);
  if (!r.ok) return `${D(base).toFixed(digits)} ${ing.baseUnit}`;
  return `${r.value.toFixed(digits)} ${unit}`;
}

/** Cost per display unit, e.g. "$4.87 / lb". */
export function showUnitCost(perBase: string | null | undefined, ing: IngredientUnits & { displayUnit?: string | null }): string {
  if (perBase === null || perBase === undefined || perBase === "") return "—";
  const unit = ing.displayUnit || ing.baseUnit;
  const one = fromBase(1, unit, ing);
  if (!one.ok || one.value.isZero()) return "—";
  const per = D(perBase).div(one.value);
  return `${per.toNumber().toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 })} / ${unit}`;
}


/** Units a recipe or count may use for an ingredient: its own dimension, custom units, and cross-dimension units when a conversion is set. */
export function unitChoicesFor(ing: IngredientUnits & { displayUnit?: string | null }): string[] {
  const out = [ing.displayUnit || ing.baseUnit, ...DISPLAY_UNITS[ing.baseUnit]];
  if (ing.densityGPerMl) out.push(...(ing.baseUnit === "g" ? DISPLAY_UNITS.ml : ing.baseUnit === "ml" ? DISPLAY_UNITS.g : []));
  if (ing.eachWeightG) out.push(...(ing.baseUnit === "each" ? DISPLAY_UNITS.g : DISPLAY_UNITS.each));
  if (ing.densityGPerMl && ing.eachWeightG && ing.baseUnit === "each") out.push(...DISPLAY_UNITS.ml);
  out.push("tsp", "tbsp");
  out.push(...Object.keys(ing.customUnits ?? {}));
  return [...new Set(out)].filter((u) => {
    const d = dimensionOf(u);
    if (!d) return true; // custom unit
    if (d === "volume" && ing.baseUnit !== "ml" && !ing.densityGPerMl) return false;
    return true;
  });
}

/** Units a recipe can use for a prep recipe, based on its yield unit. */
export function unitChoicesForYield(yieldUnit: string): string[] {
  const d = dimensionOf(yieldUnit);
  if (!d) return [yieldUnit];
  const base: BaseUnit = d === "mass" ? "g" : d === "volume" ? "ml" : "each";
  return [...new Set([yieldUnit, ...DISPLAY_UNITS[base]])];
}
