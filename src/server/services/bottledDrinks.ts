import { and, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { itemSalesLines, menuItems, posAliases, recipes } from "@/db/schema";
import { BOTTLED_DRINKS, BottledDrink, matchBottledDrink } from "@/domain/inventory/bottledDrinks";
import { audit, LocationContext, requirePermission } from "../access";
import { createIngredient, listIngredients } from "./inventory";
import { createRecipe, mapPosName, normalizeAlias, resolvePosNames, setMenuItemRecipe } from "./recipes";

/** Early enough to cover any item sales already imported; a drink recipe never changes. */
const DRINK_RECIPE_START = "2020-01-01";

export interface BottledDrinksResult {
  ingredientsCreated: string[];
  recipesCreated: string[];
  /** POS names now costed as a bottled drink, with the drink they use. */
  posNamesLinked: { posName: string; drink: string }[];
  /** POS names that look like a bottled drink but already use another recipe; left alone. */
  posNamesSkipped: { posName: string; reason: string }[];
}

async function findRecipe(db: DbOrTx, ctx: LocationContext, name: string) {
  const [r] = await db
    .select({ id: recipes.id })
    .from(recipes)
    .where(and(eq(recipes.organizationId, ctx.organizationId), sql`lower(${recipes.name}) = lower(${name})`));
  return r?.id ?? null;
}

async function findMenuItem(db: DbOrTx, ctx: LocationContext, name: string) {
  const [m] = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.organizationId, ctx.organizationId), sql`lower(${menuItems.name}) = lower(${name})`));
  return m?.id ?? null;
}

/**
 * Add the standard bottled drinks: a beverage ingredient counted in "each" and a menu recipe
 * that uses one of it, then point every POS name that rings one up at that recipe.
 * Safe to run again: existing ingredients and recipes are reused, and POS names that
 * already use a different recipe are reported, not changed.
 */
export async function addBottledDrinks(db: Db, ctx: LocationContext): Promise<BottledDrinksResult> {
  requirePermission(ctx, "inventory:manage");
  const result: BottledDrinksResult = { ingredientsCreated: [], recipesCreated: [], posNamesLinked: [], posNamesSkipped: [] };

  const have = new Map((await listIngredients(db, ctx, { includeInactive: true })).map((i) => [i.name.toLowerCase(), i.id]));
  const recipeOf = new Map<string, string>();
  const menuItemOf = new Map<string, string>();
  for (const d of BOTTLED_DRINKS) {
    let ingredientId = have.get(d.name.toLowerCase());
    if (!ingredientId) {
      const row = await createIngredient(db, ctx, { name: d.name, category: "beverage", baseUnit: "each", displayUnit: "each", storageArea: "Drinks" });
      ingredientId = row.id;
      result.ingredientsCreated.push(d.name);
    }
    let recipeId = await findRecipe(db, ctx, d.name);
    if (!recipeId) {
      const r = await createRecipe(db, ctx, {
        name: d.name,
        kind: "menu",
        salesCategory: "beverage",
        effectiveFrom: DRINK_RECIPE_START,
        yieldQuantity: "1",
        yieldUnit: "portion",
        lines: [{ ingredientId, quantity: "1", unit: "each" }],
        notes: "One bottle or can per sale.",
      });
      recipeId = r.id;
      result.recipesCreated.push(d.name);
    }
    recipeOf.set(d.key, recipeId);
    const menuItemId = await findMenuItem(db, ctx, d.name);
    if (menuItemId) menuItemOf.set(d.key, menuItemId);
  }

  // Every POS name seen in item sales, plus menu items made from POS names earlier.
  const seen = await db.selectDistinct({ rawName: itemSalesLines.rawName }).from(itemSalesLines).where(eq(itemSalesLines.organizationId, ctx.organizationId));
  const items = await db.select({ id: menuItems.id, name: menuItems.name, recipeId: menuItems.recipeId }).from(menuItems).where(eq(menuItems.organizationId, ctx.organizationId));
  const byAlias = new Map<string, string>();
  for (const n of [...seen.map((s) => s.rawName), ...items.map((i) => i.name)]) {
    const a = normalizeAlias(n);
    if (!byAlias.has(a)) byAlias.set(a, n);
  }
  const itemById = new Map(items.map((i) => [i.id, i]));
  const names = await resolvePosNames(db, ctx);
  const drinkNames = new Set(BOTTLED_DRINKS.map((d) => d.name.toLowerCase()));

  for (const [alias, posName] of [...byAlias.entries()].sort((a, b) => a[1].localeCompare(b[1]))) {
    if (drinkNames.has(alias)) continue; // the drink's own menu item
    const drink = matchBottledDrink(posName);
    if (!drink) continue;
    const recipeId = recipeOf.get(drink.key)!;
    const target = names.get(alias);
    if (target?.ignored || target?.modifierId) {
      result.posNamesSkipped.push({ posName, reason: target.ignored ? "marked as not food" : "linked to a modifier" });
      continue;
    }
    if (target?.menuItemId) {
      const item = itemById.get(target.menuItemId);
      if (!item || item.recipeId === recipeId) continue;
      if (item.recipeId) {
        result.posNamesSkipped.push({ posName, reason: `already uses another recipe (menu item "${item.name}")` });
        continue;
      }
      await setMenuItemRecipe(db, ctx, item.id, recipeId);
      item.recipeId = recipeId;
      result.posNamesLinked.push({ posName, drink: drink.name });
      continue;
    }
    const menuItemId = menuItemOf.get(drink.key);
    if (!menuItemId) continue;
    await mapPosName(db, ctx, posName, { menuItemId });
    result.posNamesLinked.push({ posName, drink: drink.name });
  }

  await audit(db, ctx, "bottled_drinks.added", "organization", ctx.organizationId, {
    ingredientsCreated: result.ingredientsCreated.length,
    recipesCreated: result.recipesCreated.length,
    posNamesLinked: result.posNamesLinked.length,
  });
  return result;
}

/**
 * Called when item sales are imported: a POS name nobody has linked yet that is clearly one of
 * the bottled drinks (e.g. a new "Beverage-Bottle-Mexican Sprite" button) is linked to that
 * drink, once the drinks have been added. Names already linked or ignored are never touched.
 */
export async function autoLinkBottledDrinkNames(tx: DbOrTx, ctx: LocationContext, rawNames: string[]) {
  const candidates = new Map<string, BottledDrink>();
  for (const n of rawNames) {
    const d = matchBottledDrink(n);
    if (d) candidates.set(normalizeAlias(n), d);
  }
  if (!candidates.size) return 0;
  const names = await resolvePosNames(tx, ctx);
  let linked = 0;
  for (const [alias, drink] of candidates) {
    if (names.has(alias)) continue;
    const menuItemId = await findMenuItem(tx, ctx, drink.name);
    if (!menuItemId) continue;
    const inserted = await tx
      .insert(posAliases)
      .values({ organizationId: ctx.organizationId, alias, menuItemId, modifierId: null, ignored: false })
      .onConflictDoNothing()
      .returning({ id: posAliases.id });
    linked += inserted.length;
  }
  return linked;
}
