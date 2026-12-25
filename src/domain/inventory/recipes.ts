import { D, Decimal, DecimalInput, ZERO } from "../money";
import { dimensionOf, IngredientUnits, normalizeUnit, toBase } from "./units";

/**
 * Recipes (spec sections 7 and 8).
 * Recipes are versioned by effective date and exploded into raw ingredients, so
 * prep items (bread, sauces) are never counted both as production and as raw usage.
 * Sub-recipes are allowed; cycles are rejected.
 */

export interface RecipeLineDef {
  ingredientId?: string | null;
  subRecipeId?: string | null;
  quantity: DecimalInput;
  unit: string;
  /** Usable share after trimming, 0 < trimYield ≤ 1. 0.8 means 20% is trimmed away. */
  trimYield?: DecimalInput | null;
}

export interface RecipeVersionDef {
  recipeId: string;
  version: number;
  /** yyyy-mm-dd, the first business date this version applies to. */
  effectiveFrom: string;
  /** How much one batch makes, in yieldUnit. Menu items are usually 1 portion. */
  yieldQuantity: DecimalInput;
  /** "portion" or a mass/volume/count unit. */
  yieldUnit: string;
  lines: RecipeLineDef[];
}

export interface RecipeBook {
  /** All versions of all recipes, any order. */
  versions: RecipeVersionDef[];
  ingredients: Map<string, IngredientUnits & { name?: string }>;
}

export type Usage = Map<string, Decimal>;

export interface ExplodeResult {
  /** Raw ingredient usage, in base units, for ONE yield unit of the recipe. */
  usage: Usage;
  errors: string[];
}

/** The version in force on a business date: the latest effectiveFrom on or before it. */
export function versionOn(book: RecipeBook, recipeId: string, date: string): RecipeVersionDef | null {
  let best: RecipeVersionDef | null = null;
  for (const v of book.versions) {
    if (v.recipeId !== recipeId || v.effectiveFrom > date) continue;
    if (!best || v.effectiveFrom > best.effectiveFrom || (v.effectiveFrom === best.effectiveFrom && v.version > best.version)) best = v;
  }
  return best;
}

/** Returns a cycle path such as ["A", "B", "A"] if adding these lines would create one, else null. */
export function findCycle(book: RecipeBook, recipeId: string, lines: RecipeLineDef[]): string[] | null {
  const childrenOf = (id: string): string[] => {
    if (id === recipeId) return lines.flatMap((l) => (l.subRecipeId ? [l.subRecipeId] : []));
    const ids = new Set<string>();
    for (const v of book.versions) if (v.recipeId === id) for (const l of v.lines) if (l.subRecipeId) ids.add(l.subRecipeId);
    return [...ids];
  };
  const stack: string[] = [];
  const done = new Set<string>();
  const visit = (id: string): string[] | null => {
    const at = stack.indexOf(id);
    if (at >= 0) return [...stack.slice(at), id];
    if (done.has(id)) return null;
    stack.push(id);
    for (const c of childrenOf(id)) {
      const cycle = visit(c);
      if (cycle) return cycle;
    }
    stack.pop();
    done.add(id);
    return null;
  };
  return visit(recipeId);
}

/** Converts an amount of a sub-recipe into that sub-recipe's yield units. */
export function amountInYieldUnits(qty: Decimal, unit: string, yieldUnit: string): Decimal | string {
  const u = normalizeUnit(unit);
  const y = normalizeUnit(yieldUnit);
  if (u === y) return qty;
  const du = dimensionOf(u);
  const dy = dimensionOf(y);
  if (!du || !dy) return `Use the sub-recipe's yield unit (${yieldUnit}) instead of ${unit}.`;
  if (du !== dy) return `Cannot convert ${unit} to ${yieldUnit} for a sub-recipe.`;
  const probe: IngredientUnits = { baseUnit: du === "mass" ? "g" : du === "volume" ? "ml" : "each" };
  const a = toBase(qty, u, probe);
  const b = toBase(1, y, probe);
  if (!a.ok || !b.ok) return "Unit conversion failed.";
  return a.value.div(b.value);
}

/**
 * Explode a recipe into raw ingredients for one unit of its yield (one portion for a menu item),
 * using the version in force on `date` at every level.
 */
export function explodeRecipe(book: RecipeBook, recipeId: string, date: string, _path: string[] = []): ExplodeResult {
  const usage: Usage = new Map();
  const errors: string[] = [];
  if (_path.includes(recipeId)) return { usage, errors: [`Recipe cycle: ${[..._path, recipeId].join(" → ")}`] };
  const v = versionOn(book, recipeId, date);
  if (!v) return { usage, errors: [`No recipe version in effect on ${date} for ${recipeId}.`] };
  const yieldQty = D(v.yieldQuantity);
  if (yieldQty.lte(0)) return { usage, errors: [`Recipe ${recipeId} has a yield of zero.`] };

  for (const line of v.lines) {
    const qty = D(line.quantity);
    const trim = D(line.trimYield ?? 1);
    if (trim.lte(0) || trim.gt(1)) {
      errors.push(`Trim yield must be between 0 and 1 (line in ${recipeId}).`);
      continue;
    }
    if (line.ingredientId) {
      const ing = book.ingredients.get(line.ingredientId);
      if (!ing) {
        errors.push(`Unknown ingredient ${line.ingredientId}.`);
        continue;
      }
      const base = toBase(qty, line.unit, ing);
      if (!base.ok) {
        errors.push(`${ing.name ?? line.ingredientId}: ${base.error}`);
        continue;
      }
      add(usage, line.ingredientId, base.value.div(trim).div(yieldQty));
    } else if (line.subRecipeId) {
      const sub = explodeRecipe(book, line.subRecipeId, date, [..._path, recipeId]);
      errors.push(...sub.errors);
      const subV = versionOn(book, line.subRecipeId, date);
      if (!subV) continue;
      const amount = amountInYieldUnits(qty, line.unit, subV.yieldUnit);
      if (typeof amount === "string") {
        errors.push(amount);
        continue;
      }
      const factor = amount.div(trim).div(yieldQty);
      for (const [id, q] of sub.usage) add(usage, id, q.times(factor));
    } else {
      errors.push(`A line in ${recipeId} has no ingredient or sub-recipe.`);
    }
  }
  return { usage, errors };
}

function add(m: Usage, id: string, q: Decimal) {
  m.set(id, (m.get(id) ?? ZERO).plus(q));
}

// ---------------------------------------------------------------------------
// Theoretical usage from item-level sales
// ---------------------------------------------------------------------------

export interface ItemSaleRow {
  businessDate: string;
  /** Null when the POS item name is not mapped to a menu item yet. */
  menuItemId: string | null;
  /** Set for modifier rows instead of menuItemId. */
  modifierId?: string | null;
  rawName: string;
  quantity: DecimalInput;
  /** Voided or returned after the food was made: still consumed ingredients. */
  preparedVoids?: DecimalInput | null;
}

export interface MenuItemDef {
  id: string;
  recipeId: string | null;
}

export interface ModifierDef {
  id: string;
  /** Signed ingredient change per modifier sold, e.g. +30 g bacon or −1 each bun. */
  lines: { ingredientId: string; quantity: DecimalInput; unit: string }[];
}

export interface TheoreticalResult {
  usage: Usage;
  /** Quantity of items with a working recipe / all items sold. */
  coverage: { mappedQty: Decimal; totalQty: Decimal; percent: Decimal | null };
  unmappedNames: string[];
  noRecipeItems: string[];
  errors: string[];
  complete: boolean;
}

export function theoreticalUsageFromSales(
  sales: ItemSaleRow[],
  book: RecipeBook,
  menuItems: Map<string, MenuItemDef>,
  modifiers: Map<string, ModifierDef> = new Map(),
): TheoreticalResult {
  const usage: Usage = new Map();
  const errors = new Set<string>();
  const unmapped = new Set<string>();
  const noRecipe = new Set<string>();
  let mappedQty = ZERO;
  let totalQty = ZERO;
  const cache = new Map<string, ExplodeResult>();

  for (const s of sales) {
    const consumed = D(s.quantity).plus(s.preparedVoids ?? 0);
    if (s.modifierId) {
      const mod = modifiers.get(s.modifierId);
      if (!mod) {
        unmapped.add(s.rawName);
        continue;
      }
      for (const l of mod.lines) {
        const ing = book.ingredients.get(l.ingredientId);
        const base = ing ? toBase(l.quantity, l.unit, ing) : ({ ok: false, error: `Unknown ingredient ${l.ingredientId}` } as const);
        if (!base.ok) {
          errors.add(base.error);
          continue;
        }
        add(usage, l.ingredientId, base.value.times(consumed));
      }
      continue;
    }
    totalQty = totalQty.plus(consumed.abs());
    if (!s.menuItemId) {
      unmapped.add(s.rawName);
      continue;
    }
    const item = menuItems.get(s.menuItemId);
    if (!item?.recipeId) {
      noRecipe.add(s.rawName);
      continue;
    }
    const key = `${item.recipeId}@${s.businessDate}`;
    let ex = cache.get(key);
    if (!ex) {
      ex = explodeRecipe(book, item.recipeId, s.businessDate);
      cache.set(key, ex);
    }
    if (ex.errors.length) {
      ex.errors.forEach((e) => errors.add(e));
      noRecipe.add(s.rawName);
      continue;
    }
    mappedQty = mappedQty.plus(consumed.abs());
    for (const [id, q] of ex.usage) add(usage, id, q.times(consumed));
  }
  const percent = totalQty.gt(0) ? mappedQty.div(totalQty).times(100) : null;
  return {
    usage,
    coverage: { mappedQty, totalQty, percent },
    unmappedNames: [...unmapped].sort(),
    noRecipeItems: [...noRecipe].sort(),
    errors: [...errors],
    complete: totalQty.gt(0) && mappedQty.eq(totalQty) && errors.size === 0 && unmapped.size === 0,
  };
}

export interface CostedUsage {
  value: Decimal;
  missingCost: string[];
  complete: boolean;
}

/** Theoretical COGS = Σ usage × unit cost. Ingredients without a cost are listed, never priced at zero silently. */
export function costUsage(usage: Usage, unitCosts: Map<string, DecimalInput | null>, includeIngredient?: (id: string) => boolean): CostedUsage {
  let value = ZERO;
  const missing: string[] = [];
  for (const [id, q] of usage) {
    if (includeIngredient && !includeIngredient(id)) continue;
    const c = unitCosts.get(id);
    if (c === null || c === undefined) {
      if (!q.isZero()) missing.push(id);
      continue;
    }
    value = value.plus(q.times(c));
  }
  return { value, missingCost: missing, complete: missing.length === 0 };
}
