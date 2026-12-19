import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import Papa from "papaparse";
import type { Db, DbOrTx } from "@/db/client";
import { ingredients, menuItems, modifierLines, modifiers, posAliases, recipeLines, recipes, recipeVersions } from "@/db/schema";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { costUsage, explodeRecipe, findCycle, RecipeBook, RecipeLineDef, RecipeVersionDef, versionOn } from "@/domain/inventory/recipes";
import { dimensionOf, normalizeUnit, toBase } from "@/domain/inventory/units";
import { D, parseAmount } from "@/domain/money";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { isUniqueViolation, latestPricedCosts, stockState, unitsOf } from "./inventory";

/**
 * Recipes, menu items, modifiers and POS name mapping.
 * Recipe versions never change after they are saved; edits create a new version with
 * an effective date, so past food cost reports keep the recipe they were calculated with.
 */

const ID = /^[0-9a-f-]{36}$/i;
export const normalizeAlias = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export async function loadRecipeBook(db: DbOrTx, ctx: LocationContext): Promise<RecipeBook> {
  const versions = await db.select().from(recipeVersions).where(eq(recipeVersions.organizationId, ctx.organizationId));
  const lines = await db.select().from(recipeLines).where(eq(recipeLines.organizationId, ctx.organizationId)).orderBy(asc(recipeLines.lineNumber));
  const ings = await db.select().from(ingredients).where(eq(ingredients.organizationId, ctx.organizationId));
  const byVersion = new Map<string, RecipeLineDef[]>();
  for (const l of lines) {
    const arr = byVersion.get(l.versionId) ?? [];
    arr.push({ ingredientId: l.ingredientId, subRecipeId: l.subRecipeId, quantity: l.quantity, unit: l.unit, trimYield: l.trimYield });
    byVersion.set(l.versionId, arr);
  }
  return {
    versions: versions.map((v) => ({
      recipeId: v.recipeId,
      version: v.version,
      effectiveFrom: v.effectiveFrom,
      yieldQuantity: v.yieldQuantity,
      yieldUnit: v.yieldUnit,
      lines: byVersion.get(v.id) ?? [],
    })),
    ingredients: new Map(ings.map((i) => [i.id, { ...unitsOf(i), name: i.name }])),
  };
}

/** Cost per base unit for each ingredient: ledger average cost, else latest invoice price. */
export async function currentUnitCosts(db: DbOrTx, ctx: LocationContext, at?: { instant: Date; date: string }) {
  const state = await stockState(db, ctx, at?.instant);
  const priced = await latestPricedCosts(db, ctx, at?.date);
  const out = new Map<string, string | null>();
  for (const [id, c] of priced) out.set(id, c);
  for (const [id, s] of state) if (s.unitCost) out.set(id, s.unitCost.toString());
  return out;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export interface RecipeLineInput {
  ingredientId?: string | null;
  subRecipeId?: string | null;
  quantity: string;
  unit: string;
  trimYield?: string | null;
}

export interface RecipeVersionInput {
  effectiveFrom: string;
  yieldQuantity: string;
  yieldUnit: string;
  lines: RecipeLineInput[];
  notes?: string | null;
}

function validateVersion(book: RecipeBook, recipeId: string, input: RecipeVersionInput, knownRecipes: Set<string>): RecipeVersionDef {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom)) throw new AppError("bad_request", "Choose the date this recipe starts.");
  const y = parseAmount(input.yieldQuantity);
  if (!y || y.lte(0)) throw new AppError("bad_request", "Yield must be a positive number.");
  const yieldUnit = input.yieldUnit?.trim() ? (normalizeUnit(input.yieldUnit) === "portions" ? "portion" : normalizeUnit(input.yieldUnit)) : "portion";
  if (yieldUnit !== "portion" && !dimensionOf(yieldUnit)) throw new AppError("bad_request", `Yield unit "${input.yieldUnit}" is not a known unit. Use portion, a weight, a volume or each.`);
  const lines = input.lines.filter((l) => (l.ingredientId || l.subRecipeId) && String(l.quantity ?? "").trim() !== "");
  if (!lines.length) throw new AppError("bad_request", "Add at least one ingredient.");
  if (lines.length > 200) throw new AppError("bad_request", "Recipes are limited to 200 lines.");
  const defs: RecipeLineDef[] = lines.map((l, i) => {
    const n = i + 1;
    if (!!l.ingredientId === !!l.subRecipeId) throw new AppError("bad_request", `Line ${n}: pick one ingredient or one prep recipe.`);
    const q = parseAmount(l.quantity);
    if (!q || q.lte(0)) throw new AppError("bad_request", `Line ${n}: quantity must be positive.`);
    const trim = l.trimYield && String(l.trimYield).trim() !== "" ? parseAmount(String(l.trimYield).replace("%", "")) : D(1);
    let t = trim;
    if (t && String(l.trimYield ?? "").includes("%")) t = t.div(100);
    if (!t || t.lte(0) || t.gt(1)) throw new AppError("bad_request", `Line ${n}: usable yield must be more than 0% and at most 100%.`);
    if (l.ingredientId) {
      const ing = book.ingredients.get(l.ingredientId);
      if (!ing) throw new AppError("bad_request", `Line ${n}: unknown ingredient.`);
      const conv = toBase(q, l.unit, ing);
      if (!conv.ok) throw new AppError("bad_request", `Line ${n} (${ing.name}): ${conv.error}`);
    } else if (!knownRecipes.has(l.subRecipeId!)) {
      throw new AppError("bad_request", `Line ${n}: unknown prep recipe.`);
    }
    return { ingredientId: l.ingredientId || null, subRecipeId: l.subRecipeId || null, quantity: q.toString(), unit: normalizeUnit(l.unit) === "portions" ? "portion" : normalizeUnit(l.unit), trimYield: t.toString() };
  });
  const cycle = findCycle(book, recipeId, defs);
  if (cycle) throw new AppError("bad_request", "A recipe cannot include itself, directly or through a prep recipe.");
  return { recipeId, version: 0, effectiveFrom: input.effectiveFrom, yieldQuantity: y.toString(), yieldUnit, lines: defs };
}

async function insertVersion(tx: DbOrTx, ctx: LocationContext, def: RecipeVersionDef, version: number, notes?: string | null) {
  const [v] = await tx
    .insert(recipeVersions)
    .values({
      organizationId: ctx.organizationId,
      recipeId: def.recipeId,
      version,
      effectiveFrom: def.effectiveFrom,
      yieldQuantity: String(def.yieldQuantity),
      yieldUnit: def.yieldUnit,
      notes: notes?.trim() || null,
      createdBy: ctx.userId,
    })
    .returning();
  await tx.insert(recipeLines).values(
    def.lines.map((l, i) => ({
      organizationId: ctx.organizationId,
      versionId: v.id,
      lineNumber: i + 1,
      ingredientId: l.ingredientId ?? null,
      subRecipeId: l.subRecipeId ?? null,
      quantity: String(l.quantity),
      unit: l.unit,
      trimYield: String(l.trimYield ?? "1"),
    })),
  );
  return v;
}

/** Explode against the book with the new version in place, to catch sub-recipe unit problems before saving. */
function checkExplodes(book: RecipeBook, def: RecipeVersionDef, version: number) {
  const trial: RecipeBook = { ...book, versions: [...book.versions, { ...def, version }] };
  const r = explodeRecipe(trial, def.recipeId, def.effectiveFrom);
  if (r.errors.length) throw new AppError("bad_request", r.errors[0]);
}

export async function createRecipe(
  db: Db,
  ctx: LocationContext,
  input: { name: string; kind: "menu" | "prep"; salesCategory?: string } & RecipeVersionInput,
) {
  requirePermission(ctx, "inventory:manage");
  const name = input.name?.trim();
  if (!name) throw new AppError("bad_request", "Give the recipe a name.");
  if (!["menu", "prep"].includes(input.kind)) throw new AppError("bad_request", "Choose menu item or prep recipe.");
  try {
    return await db.transaction(async (tx) => {
      const book = await loadRecipeBook(tx, ctx);
      const known = new Set(book.versions.map((v) => v.recipeId));
      const [r] = await tx.insert(recipes).values({ organizationId: ctx.organizationId, name, kind: input.kind }).returning();
      const def = validateVersion(book, r.id, input, known);
      checkExplodes(book, def, 1);
      await insertVersion(tx, ctx, def, 1, input.notes);
      if (input.kind === "menu") {
        await linkMenuItem(tx, ctx, name, r.id, input.salesCategory);
      }
      await audit(tx, ctx, "recipe.created", "recipe", r.id, { name, kind: input.kind });
      return r;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", `A recipe called "${name}" already exists. Add a new version to it instead.`);
    throw e;
  }
}

export async function addRecipeVersion(db: Db, ctx: LocationContext, recipeId: string, input: RecipeVersionInput) {
  requirePermission(ctx, "inventory:manage");
  return db.transaction(async (tx) => {
    const r = await getRecipeRow(tx, ctx, recipeId, true);
    const book = await loadRecipeBook(tx, ctx);
    const known = new Set([...book.versions.map((v) => v.recipeId), r.id]);
    const def = validateVersion(book, r.id, input, known);
    const mine = book.versions.filter((v) => v.recipeId === r.id);
    if (mine.some((v) => v.effectiveFrom === def.effectiveFrom))
      throw new AppError("conflict", `There is already a version starting ${def.effectiveFrom}. Pick another date.`);
    const version = Math.max(0, ...mine.map((v) => v.version)) + 1;
    checkExplodes(book, def, version);
    const v = await insertVersion(tx, ctx, def, version, input.notes);
    await audit(tx, ctx, "recipe.version_added", "recipe", r.id, { version, effectiveFrom: def.effectiveFrom });
    return v;
  });
}

/** Point the menu item with this name (case-insensitive) at a recipe, creating the item if needed. */
async function linkMenuItem(tx: DbOrTx, ctx: LocationContext, name: string, recipeId: string, salesCategory = "food") {
  const [existing] = await tx
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.organizationId, ctx.organizationId), sql`lower(${menuItems.name}) = lower(${name})`));
  if (existing) await tx.update(menuItems).set({ recipeId, updatedAt: new Date() }).where(eq(menuItems.id, existing.id));
  else await tx.insert(menuItems).values({ organizationId: ctx.organizationId, name, recipeId, salesCategory });
}

async function getRecipeRow(db: DbOrTx, ctx: LocationContext, id: string, lock = false) {
  if (!ID.test(id)) throw new AppError("not_found", "Recipe not found.");
  const q = db.select().from(recipes).where(and(eq(recipes.id, id), eq(recipes.organizationId, ctx.organizationId)));
  const [r] = lock ? await q.for("update") : await q;
  if (!r) throw new AppError("not_found", "Recipe not found.");
  return r;
}

export async function listRecipes(db: DbOrTx, ctx: LocationContext, today: string) {
  const rows = await db.select().from(recipes).where(eq(recipes.organizationId, ctx.organizationId)).orderBy(asc(recipes.kind), asc(recipes.name));
  const book = await loadRecipeBook(db, ctx);
  const costs = await currentUnitCosts(db, ctx);
  return rows.map((r) => {
    const v = versionOn(book, r.id, today) ?? [...book.versions].filter((x) => x.recipeId === r.id).sort((a, b) => b.version - a.version)[0];
    const ex = v ? explodeRecipe(book, r.id, v.effectiveFrom > today ? v.effectiveFrom : today) : null;
    const cost = ex && !ex.errors.length ? costUsage(ex.usage, costs) : null;
    return {
      ...r,
      current: v ?? null,
      versions: book.versions.filter((x) => x.recipeId === r.id).length,
      costPerYield: cost ? cost.value.toFixed(4) : null,
      costComplete: cost?.complete ?? false,
      errors: ex?.errors ?? [],
    };
  });
}

export async function getRecipeDetail(db: DbOrTx, ctx: LocationContext, recipeId: string, date: string) {
  const r = await getRecipeRow(db, ctx, recipeId);
  const versions = await db.select().from(recipeVersions).where(eq(recipeVersions.recipeId, r.id)).orderBy(desc(recipeVersions.version));
  const lines = versions.length
    ? await db.select().from(recipeLines).where(inArray(recipeLines.versionId, versions.map((v) => v.id))).orderBy(asc(recipeLines.lineNumber))
    : [];
  const book = await loadRecipeBook(db, ctx);
  const costs = await currentUnitCosts(db, ctx);
  const current = versionOn(book, r.id, date);
  const ex = explodeRecipe(book, r.id, current ? date : (versions[0]?.effectiveFrom ?? date));
  const cost = costUsage(ex.usage, costs);
  const [menuItem] = await db.select().from(menuItems).where(and(eq(menuItems.organizationId, ctx.organizationId), eq(menuItems.recipeId, r.id)));
  return {
    recipe: r,
    menuItem: menuItem ?? null,
    versions: versions.map((v) => ({ ...v, lines: lines.filter((l) => l.versionId === v.id) })),
    currentVersion: current?.version ?? null,
    exploded: [...ex.usage.entries()].map(([id, q]) => ({ ingredientId: id, quantity: q.toString(), unitCost: costs.get(id) ?? null })),
    cost: { value: cost.value.toFixed(4), missingCost: cost.missingCost, complete: cost.complete && ex.errors.length === 0 },
    errors: ex.errors,
  };
}

// ---------------------------------------------------------------------------
// Recipe CSV import / export
// ---------------------------------------------------------------------------

export const RECIPE_CSV_COLUMNS = ["recipe", "kind", "effective_from", "yield_quantity", "yield_unit", "item_type", "item", "quantity", "unit", "usable_yield"] as const;

export async function exportRecipesCsv(db: DbOrTx, ctx: LocationContext) {
  const rs = await db.select().from(recipes).where(eq(recipes.organizationId, ctx.organizationId));
  const vs = await db.select().from(recipeVersions).where(eq(recipeVersions.organizationId, ctx.organizationId)).orderBy(asc(recipeVersions.effectiveFrom));
  const ls = await db.select().from(recipeLines).where(eq(recipeLines.organizationId, ctx.organizationId)).orderBy(asc(recipeLines.lineNumber));
  const ings = await db.select({ id: ingredients.id, name: ingredients.name }).from(ingredients).where(eq(ingredients.organizationId, ctx.organizationId));
  const ingName = new Map(ings.map((i) => [i.id, i.name]));
  const rName = new Map(rs.map((r) => [r.id, r]));
  const rows: string[][] = [];
  for (const v of vs) {
    const r = rName.get(v.recipeId)!;
    for (const l of ls.filter((x) => x.versionId === v.id)) {
      rows.push([
        r.name, r.kind, v.effectiveFrom, v.yieldQuantity, v.yieldUnit,
        l.ingredientId ? "ingredient" : "recipe",
        l.ingredientId ? ingName.get(l.ingredientId)! : rName.get(l.subRecipeId!)!.name,
        l.quantity, l.unit, l.trimYield,
      ]);
    }
  }
  // Guard against spreadsheet formula injection.
  const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s);
  return Papa.unparse({ fields: [...RECIPE_CSV_COLUMNS], data: rows.map((r) => r.map((c) => safe(String(c)))) });
}

/** Import recipes from CSV. Each (recipe, effective_from) group becomes one version. Unknown ingredients are errors, never created silently. */
export async function importRecipesCsv(db: Db, ctx: LocationContext, text: string) {
  requirePermission(ctx, "inventory:manage");
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  const missingCols = RECIPE_CSV_COLUMNS.filter((c) => c !== "usable_yield" && !parsed.meta.fields?.includes(c));
  if (missingCols.length) throw new AppError("bad_request", `Missing columns: ${missingCols.join(", ")}.`);
  if (parsed.data.length > 5000) throw new AppError("bad_request", "Import up to 5,000 lines at a time.");
  const groups = new Map<string, { name: string; kind: string; effectiveFrom: string; yieldQuantity: string; yieldUnit: string; lines: { type: string; item: string; quantity: string; unit: string; trim: string; row: number }[] }>();
  const errors: string[] = [];
  parsed.data.forEach((r, i) => {
    const row = i + 2;
    const name = r.recipe?.trim();
    const date = normalizeDate(r.effective_from ?? "");
    if (!name) return errors.push(`Row ${row}: recipe name is missing.`);
    if (!date) return errors.push(`Row ${row}: effective_from is not a date.`);
    const key = `${name.toLowerCase()}|${date}`;
    const g = groups.get(key) ?? { name, kind: (r.kind || "menu").trim().toLowerCase(), effectiveFrom: date, yieldQuantity: r.yield_quantity?.trim() || "1", yieldUnit: r.yield_unit?.trim() || "portion", lines: [] };
    g.lines.push({ type: (r.item_type || "ingredient").trim().toLowerCase(), item: (r.item ?? "").trim(), quantity: (r.quantity ?? "").trim(), unit: (r.unit ?? "").trim(), trim: (r.usable_yield ?? "").trim(), row });
    groups.set(key, g);
  });
  if (errors.length) throw new AppError("bad_request", "Some rows could not be read.", { errors: errors.slice(0, 30) });

  return db.transaction(async (tx) => {
    const ings = await tx.select().from(ingredients).where(eq(ingredients.organizationId, ctx.organizationId));
    const ingBy = new Map(ings.map((i) => [i.name.toLowerCase(), i.id]));
    const existing = await tx.select().from(recipes).where(eq(recipes.organizationId, ctx.organizationId));
    const recipeBy = new Map(existing.map((r) => [r.name.toLowerCase(), r]));
    // Create recipe identities first so prep recipes can be referenced by name in the same file.
    for (const g of groups.values()) {
      if (!recipeBy.has(g.name.toLowerCase())) {
        if (!["menu", "prep"].includes(g.kind)) throw new AppError("bad_request", `${g.name}: kind must be menu or prep.`);
        const [r] = await tx.insert(recipes).values({ organizationId: ctx.organizationId, name: g.name, kind: g.kind as "menu" | "prep" }).returning();
        recipeBy.set(g.name.toLowerCase(), r);
        if (r.kind === "menu") await linkMenuItem(tx, ctx, r.name, r.id);
      }
    }
    // Prep recipes first (in date order) so menu recipes that use them validate.
    const ordered = [...groups.values()].sort((a, b) => (a.kind === b.kind ? a.effectiveFrom.localeCompare(b.effectiveFrom) : a.kind === "prep" ? -1 : 1));
    let created = 0;
    let skipped = 0;
    for (const g of ordered) {
      const r = recipeBy.get(g.name.toLowerCase())!;
      const book = await loadRecipeBook(tx, ctx);
      if (book.versions.some((v) => v.recipeId === r.id && v.effectiveFrom === g.effectiveFrom)) {
        skipped++;
        continue;
      }
      const lines: RecipeLineInput[] = g.lines.map((l) => {
        const target = l.type === "recipe" ? recipeBy.get(l.item.toLowerCase())?.id : ingBy.get(l.item.toLowerCase());
        if (!target) throw new AppError("bad_request", `Row ${l.row}: no ${l.type === "recipe" ? "prep recipe" : "ingredient"} called "${l.item}". Add it first.`);
        return l.type === "recipe"
          ? { subRecipeId: target, quantity: l.quantity, unit: l.unit, trimYield: l.trim || null }
          : { ingredientId: target, quantity: l.quantity, unit: l.unit, trimYield: l.trim || null };
      });
      const known = new Set([...book.versions.map((v) => v.recipeId), ...[...recipeBy.values()].map((x) => x.id)]);
      let def: RecipeVersionDef;
      try {
        def = validateVersion(book, r.id, { effectiveFrom: g.effectiveFrom, yieldQuantity: g.yieldQuantity, yieldUnit: g.yieldUnit, lines }, known);
      } catch (e) {
        throw new AppError("bad_request", `${g.name} (${g.effectiveFrom}): ${(e as Error).message}`);
      }
      const version = Math.max(0, ...book.versions.filter((v) => v.recipeId === r.id).map((v) => v.version)) + 1;
      checkExplodes(book, def, version);
      await insertVersion(tx, ctx, def, version);
      created++;
    }
    await audit(tx, ctx, "recipe.imported", "recipe", ctx.organizationId, { created, skipped });
    return { created, skipped };
  });
}

// ---------------------------------------------------------------------------
// Menu items, modifiers and POS names
// ---------------------------------------------------------------------------

export async function listMenuItems(db: DbOrTx, ctx: LocationContext) {
  return db
    .select({ item: menuItems, recipeName: recipes.name })
    .from(menuItems)
    .leftJoin(recipes, eq(recipes.id, menuItems.recipeId))
    .where(eq(menuItems.organizationId, ctx.organizationId))
    .orderBy(asc(menuItems.name));
}

export async function createMenuItem(db: DbOrTx, ctx: LocationContext, input: { name: string; recipeId?: string | null; salesCategory?: string }) {
  requirePermission(ctx, "inventory:manage");
  const name = input.name?.trim();
  if (!name) throw new AppError("bad_request", "Give the menu item a name.");
  if (input.recipeId) await getRecipeRow(db, ctx, input.recipeId);
  try {
    const [row] = await db
      .insert(menuItems)
      .values({ organizationId: ctx.organizationId, name, recipeId: input.recipeId || null, salesCategory: input.salesCategory ?? "food" })
      .returning();
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", `A menu item called "${name}" already exists.`);
    throw e;
  }
}

export async function setMenuItemRecipe(db: DbOrTx, ctx: LocationContext, menuItemId: string, recipeId: string | null) {
  requirePermission(ctx, "inventory:manage");
  if (recipeId) await getRecipeRow(db, ctx, recipeId);
  const [row] = await db
    .update(menuItems)
    .set({ recipeId, updatedAt: new Date() })
    .where(and(eq(menuItems.id, menuItemId), eq(menuItems.organizationId, ctx.organizationId)))
    .returning();
  if (!row) throw new AppError("not_found", "Menu item not found.");
  await audit(db, ctx, "menu_item.recipe_set", "menu_item", row.id, { recipeId });
  return row;
}

export async function createModifier(db: Db, ctx: LocationContext, input: { name: string; lines: { ingredientId: string; quantity: string; unit: string }[] }) {
  requirePermission(ctx, "inventory:manage");
  const name = input.name?.trim();
  if (!name) throw new AppError("bad_request", "Give the modifier a name.");
  const book = await loadRecipeBook(db, ctx);
  const lines = input.lines.filter((l) => l.ingredientId && String(l.quantity).trim());
  if (!lines.length) throw new AppError("bad_request", "Add at least one ingredient change.");
  for (const l of lines) {
    const ing = book.ingredients.get(l.ingredientId);
    if (!ing) throw new AppError("bad_request", "Unknown ingredient.");
    const q = parseAmount(l.quantity);
    if (!q || q.isZero()) throw new AppError("bad_request", "Quantity cannot be zero. Use a negative number to remove an ingredient.");
    const c = toBase(q.abs(), l.unit, ing);
    if (!c.ok) throw new AppError("bad_request", `${ing.name}: ${c.error}`);
  }
  try {
    return await db.transaction(async (tx) => {
      const [m] = await tx.insert(modifiers).values({ organizationId: ctx.organizationId, name }).returning();
      await tx.insert(modifierLines).values(lines.map((l) => ({ organizationId: ctx.organizationId, modifierId: m.id, ingredientId: l.ingredientId, quantity: D(l.quantity).toString(), unit: normalizeUnit(l.unit) })));
      return m;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", `A modifier called "${name}" already exists.`);
    throw e;
  }
}

export async function listModifiers(db: DbOrTx, ctx: LocationContext) {
  const ms = await db.select().from(modifiers).where(eq(modifiers.organizationId, ctx.organizationId)).orderBy(asc(modifiers.name));
  const ls = ms.length ? await db.select().from(modifierLines).where(inArray(modifierLines.modifierId, ms.map((m) => m.id))) : [];
  return ms.map((m) => ({ ...m, lines: ls.filter((l) => l.modifierId === m.id) }));
}

export type AliasTarget = { menuItemId: string } | { modifierId: string } | { ignored: true };

export async function mapPosName(db: DbOrTx, ctx: LocationContext, rawName: string, target: AliasTarget) {
  requirePermission(ctx, "inventory:manage");
  const alias = normalizeAlias(rawName);
  if (!alias) throw new AppError("bad_request", "Name is empty.");
  const values = {
    menuItemId: "menuItemId" in target ? target.menuItemId : null,
    modifierId: "modifierId" in target ? target.modifierId : null,
    ignored: "ignored" in target,
  };
  if (values.menuItemId) {
    const [m] = await db.select({ id: menuItems.id }).from(menuItems).where(and(eq(menuItems.id, values.menuItemId), eq(menuItems.organizationId, ctx.organizationId)));
    if (!m) throw new AppError("not_found", "Menu item not found.");
  }
  if (values.modifierId) {
    const [m] = await db.select({ id: modifiers.id }).from(modifiers).where(and(eq(modifiers.id, values.modifierId), eq(modifiers.organizationId, ctx.organizationId)));
    if (!m) throw new AppError("not_found", "Modifier not found.");
  }
  const [row] = await db
    .insert(posAliases)
    .values({ organizationId: ctx.organizationId, alias, ...values })
    .onConflictDoUpdate({ target: [posAliases.organizationId, posAliases.alias], set: values })
    .returning();
  await audit(db, ctx, "pos_name.mapped", "pos_alias", row.id, { alias, ...values });
  return row;
}

/** Resolve POS names: explicit aliases first, then an exact (case-insensitive) menu item or modifier name. */
export async function resolvePosNames(db: DbOrTx, ctx: LocationContext) {
  const aliases = await db.select().from(posAliases).where(eq(posAliases.organizationId, ctx.organizationId));
  const items = await db.select({ id: menuItems.id, name: menuItems.name }).from(menuItems).where(eq(menuItems.organizationId, ctx.organizationId));
  const mods = await db.select({ id: modifiers.id, name: modifiers.name }).from(modifiers).where(eq(modifiers.organizationId, ctx.organizationId));
  const out = new Map<string, { menuItemId: string | null; modifierId: string | null; ignored: boolean }>();
  for (const m of mods) out.set(normalizeAlias(m.name), { menuItemId: null, modifierId: m.id, ignored: false });
  for (const i of items) out.set(normalizeAlias(i.name), { menuItemId: i.id, modifierId: null, ignored: false });
  for (const a of aliases) out.set(a.alias, { menuItemId: a.menuItemId, modifierId: a.modifierId, ignored: a.ignored });
  return out;
}

/** Most POS names one bulk action may name. */
export const MAX_BULK_POS_NAMES = 500;

function cleanNames(rawNames: string[]) {
  if (!Array.isArray(rawNames) || rawNames.some((n) => typeof n !== "string")) throw new AppError("bad_request", "Invalid selection.");
  const byAlias = new Map<string, string>();
  for (const n of rawNames) {
    const a = normalizeAlias(n);
    if (a && !byAlias.has(a)) byAlias.set(a, n.trim().replace(/\s+/g, " "));
  }
  if (byAlias.size > MAX_BULK_POS_NAMES) throw new AppError("bad_request", `Select ${MAX_BULK_POS_NAMES} or fewer names at a time.`);
  return byAlias;
}

/**
 * Create a menu item for each POS name (named exactly as the POS prints it) and link
 * the name to it. A menu item with that name already existing is reused. The items
 * start without a recipe; they count toward theoretical cost once one is attached.
 */
export async function createMenuItemsForPosNames(db: Db, ctx: LocationContext, rawNames: string[]) {
  requirePermission(ctx, "inventory:manage");
  const names = cleanNames(rawNames);
  return db.transaction(async (tx) => {
    let created = 0;
    for (const [alias, name] of names) {
      const inserted = await tx
        .insert(menuItems)
        .values({ organizationId: ctx.organizationId, name, salesCategory: "food" })
        .onConflictDoNothing()
        .returning({ id: menuItems.id });
      const [item] = inserted.length
        ? inserted
        : await tx.select({ id: menuItems.id }).from(menuItems).where(and(eq(menuItems.organizationId, ctx.organizationId), sql`lower(${menuItems.name}) = ${name.toLowerCase()}`));
      if (inserted.length) created++;
      await tx
        .insert(posAliases)
        .values({ organizationId: ctx.organizationId, alias, menuItemId: item.id, modifierId: null, ignored: false })
        .onConflictDoUpdate({ target: [posAliases.organizationId, posAliases.alias], set: { menuItemId: item.id, modifierId: null, ignored: false } });
    }
    await audit(tx, ctx, "menu_item.bulk_created_from_pos", "organization", ctx.organizationId, { names: names.size, created });
    return { linked: names.size, created };
  });
}

/** Mark several POS names as not food (left out of theoretical usage). */
export async function ignorePosNames(db: Db, ctx: LocationContext, rawNames: string[]) {
  requirePermission(ctx, "inventory:manage");
  const names = cleanNames(rawNames);
  return db.transaction(async (tx) => {
    for (const alias of names.keys()) {
      await tx
        .insert(posAliases)
        .values({ organizationId: ctx.organizationId, alias, menuItemId: null, modifierId: null, ignored: true })
        .onConflictDoUpdate({ target: [posAliases.organizationId, posAliases.alias], set: { menuItemId: null, modifierId: null, ignored: true } });
    }
    await audit(tx, ctx, "pos_name.bulk_ignored", "organization", ctx.organizationId, { names: names.size });
    return { ignored: names.size };
  });
}
