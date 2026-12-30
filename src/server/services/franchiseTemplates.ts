import { and, asc, eq, sql } from "drizzle-orm";
import Papa from "papaparse";
import type { Db } from "@/db/client";
import { auditEvents, franchiseTemplates, type FranchiseTemplateIngredient } from "@/db/schema";
import { SPEND_CATEGORIES } from "@/domain/costEngine";
import { BASE_UNITS } from "@/domain/inventory/units";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError, isAppError } from "../errors";
import { createIngredient, listIngredients, listVendorProducts, mapVendorProduct } from "./inventory";
import { importRecipesCsv, MAX_RECIPE_CSV_LINES, RECIPE_CSV_COLUMNS } from "./recipes";

/**
 * Franchise recipe sets: a brand's ingredient list and recipes, uploaded once by a platform
 * admin and copied into any store that picks the brand. Copying is idempotent: ingredients
 * that already exist (by name) and recipe versions already saved are skipped, so a store
 * can apply the set again after its first invoices arrive to link more purchased products, or to
 * pick up what was added to the set since. franchiseSync.ts adds to a set from its source store.
 */

/** Platform admins are listed by user id in PLATFORM_ADMIN_USER_IDS (comma separated). */
export function isPlatformAdmin(userId: string): boolean {
  return (process.env.PLATFORM_ADMIN_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(userId);
}

function requirePlatformAdmin(userId: string) {
  if (!isPlatformAdmin(userId)) throw new AppError("forbidden", "Only platform admins can change franchise recipe sets.");
}

const KEY_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

export function parseCsv(text: string) {
  return Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
}

export const TEMPLATE_INGREDIENT_COLUMNS = ["ingredient", "category", "base_unit", "density_g_per_ml", "each_weight_g", "custom_units", "item_number", "pack"] as const;

/** Read the ingredient list CSV. Every row is checked here so a bad file never replaces a good set. */
export function parseTemplateIngredients(text: string): FranchiseTemplateIngredient[] {
  const parsed = parseCsv(text);
  const fields = parsed.meta.fields ?? [];
  for (const c of ["ingredient", "category", "base_unit"]) if (!fields.includes(c)) throw new AppError("bad_request", `Missing column: ${c}.`);
  const errors: string[] = [];
  const seen = new Set<string>();
  const out: FranchiseTemplateIngredient[] = [];
  parsed.data.forEach((r, i) => {
    const row = i + 2;
    const name = (r.ingredient ?? "").trim();
    if (!name) return errors.push(`Row ${row}: ingredient name is missing.`);
    if (seen.has(name.toLowerCase())) return errors.push(`Row ${row}: "${name}" is listed twice.`);
    seen.add(name.toLowerCase());
    const category = (r.category ?? "").trim().toLowerCase();
    if (!(SPEND_CATEGORIES as readonly string[]).includes(category)) return errors.push(`Row ${row}: unknown category "${r.category}".`);
    const baseUnit = (r.base_unit ?? "").trim().toLowerCase();
    if (!(BASE_UNITS as readonly string[]).includes(baseUnit)) return errors.push(`Row ${row}: base unit must be g, ml or each.`);
    let customUnits: Record<string, string> = {};
    const rawCustom = (r.custom_units ?? "").trim();
    if (rawCustom) {
      try {
        const obj = JSON.parse(rawCustom) as unknown;
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error();
        customUnits = Object.fromEntries(Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      } catch {
        return errors.push(`Row ${row}: custom_units must be JSON such as {"slice": "21"}.`);
      }
    }
    const num = (v: string | undefined) => (v ?? "").trim() || null;
    out.push({
      name,
      category,
      baseUnit,
      densityGPerMl: num(r.density_g_per_ml),
      eachWeightG: num(r.each_weight_g),
      customUnits,
      itemNumber: num(r.item_number ?? r.pfg_or_chr_item_number),
      pack: num(r.pack),
    });
  });
  if (errors.length) throw new AppError("bad_request", "Some ingredient rows could not be read.", { errors: errors.slice(0, 30) });
  if (!out.length) throw new AppError("bad_request", "The ingredient file has no rows.");
  return out;
}

function checkRecipesCsv(text: string, ingredientNames: Set<string>) {
  const parsed = parseCsv(text);
  const missingCols = RECIPE_CSV_COLUMNS.filter((c) => c !== "usable_yield" && !parsed.meta.fields?.includes(c));
  if (missingCols.length) throw new AppError("bad_request", `Missing columns: ${missingCols.join(", ")}.`);
  if (!parsed.data.length) throw new AppError("bad_request", "The recipe file has no rows.");
  if (parsed.data.length > MAX_RECIPE_CSV_LINES) throw new AppError("bad_request", "A recipe set can have up to 5,000 lines.");
  const recipeNames = new Set(parsed.data.map((r) => (r.recipe ?? "").trim().toLowerCase()));
  const errors: string[] = [];
  parsed.data.forEach((r, i) => {
    const item = (r.item ?? "").trim();
    const type = (r.item_type || "ingredient").trim().toLowerCase();
    if (type === "recipe" ? !recipeNames.has(item.toLowerCase()) : ingredientNames.size > 0 && !ingredientNames.has(item.toLowerCase()))
      errors.push(`Row ${i + 2}: no ${type === "recipe" ? "prep recipe" : "ingredient"} called "${item}" in this set.`);
  });
  if (errors.length) throw new AppError("bad_request", "Some recipe rows point at items that are not in the set.", { errors: errors.slice(0, 30) });
  return { lines: parsed.data.length, recipes: recipeNames.size };
}

/**
 * Upload one file of a set: the ingredient list or the recipe CSV (told apart by their columns).
 * Creates the set on first upload and bumps its version on every change.
 */
export async function saveTemplateFile(db: Db, userId: string, input: { key: string; name: string }, text: string) {
  requirePlatformAdmin(userId);
  const key = input.key.trim().toLowerCase();
  const name = input.name.trim();
  if (!KEY_RE.test(key)) throw new AppError("bad_request", "Use a short key of lowercase letters, numbers and dashes.");
  if (name.length < 2 || name.length > 80) throw new AppError("bad_request", "Give the recipe set a name.");
  const header = parseCsv(text.split(/\r?\n/, 1)[0] ?? "").meta.fields ?? [];
  const [existing] = await db.select().from(franchiseTemplates).where(eq(franchiseTemplates.key, key));
  if (header.includes("base_unit")) {
    const ings = parseTemplateIngredients(text);
    if (existing?.recipesCsv) checkRecipesCsv(existing.recipesCsv, new Set(ings.map((i) => i.name.toLowerCase())));
    await upsert(db, userId, key, name, { ingredients: ings });
    return { kind: "ingredients" as const, count: ings.length, message: `Saved ${ings.length} ingredients to ${name}.` };
  }
  if (header.includes("recipe") && header.includes("item_type")) {
    const r = checkRecipesCsv(text, new Set((existing?.ingredients ?? []).map((i) => i.name.toLowerCase())));
    await upsert(db, userId, key, name, { recipesCsv: text.replace(/^\uFEFF/, ""), recipeCount: r.recipes });
    return { kind: "recipes" as const, count: r.recipes, message: `Saved ${r.recipes} recipes (${r.lines} lines) to ${name}.` };
  }
  throw new AppError("bad_request", "Upload the ingredient list (with a base_unit column) or the recipe CSV.");
}

async function upsert(db: Db, userId: string, key: string, name: string, patch: { ingredients?: FranchiseTemplateIngredient[]; recipesCsv?: string; recipeCount?: number }) {
  await db
    .insert(franchiseTemplates)
    .values({ key, name, updatedBy: userId, ...patch })
    .onConflictDoUpdate({
      target: franchiseTemplates.key,
      set: { name, updatedBy: userId, updatedAt: new Date(), version: sql`${franchiseTemplates.version} + 1`, ...patch },
    });
}

const countRecipes = (csv: string) => (csv ? new Set(parseCsv(csv).data.map((x) => (x.recipe ?? "").trim().toLowerCase())).size : 0);

/** Sets a store can choose from, with sizes. Content is never sent to the browser, and the recipe CSV is not read. */
export async function listTemplates(db: Db) {
  const rows = await db
    .select({
      id: franchiseTemplates.id,
      key: franchiseTemplates.key,
      name: franchiseTemplates.name,
      version: franchiseTemplates.version,
      updatedAt: franchiseTemplates.updatedAt,
      ingredientCount: sql<number>`jsonb_array_length(${franchiseTemplates.ingredients})`,
      recipeCount: franchiseTemplates.recipeCount,
      sourceOrganizationId: franchiseTemplates.sourceOrganizationId,
      syncedAt: franchiseTemplates.syncedAt,
      syncNote: franchiseTemplates.syncNote,
    })
    .from(franchiseTemplates)
    .where(eq(franchiseTemplates.active, true))
    .orderBy(asc(franchiseTemplates.name));
  // Sets saved before recipe_count existed: count once and save it.
  for (const r of rows) {
    if (r.recipeCount !== null) continue;
    const [t] = await db.select({ csv: franchiseTemplates.recipesCsv }).from(franchiseTemplates).where(eq(franchiseTemplates.id, r.id));
    r.recipeCount = countRecipes(t?.csv ?? "");
    await db.update(franchiseTemplates).set({ recipeCount: r.recipeCount }).where(eq(franchiseTemplates.id, r.id));
  }
  return rows.map((r) => ({ ...r, ingredientCount: Number(r.ingredientCount), recipeCount: r.recipeCount ?? 0 }));
}

/** The newest version of each set this company has added, by set key. */
export async function appliedVersions(db: Db, ctx: LocationContext) {
  const rows = await db
    .select({ key: sql<string>`${auditEvents.data}->>'key'`, version: sql<number>`max((${auditEvents.data}->>'version')::int)` })
    .from(auditEvents)
    .where(and(eq(auditEvents.organizationId, ctx.organizationId), eq(auditEvents.action, "franchise_template.applied")))
    .groupBy(sql`1`);
  return new Map(rows.map((r) => [r.key, Number(r.version)]));
}

/** "Schlotzsky's Q4 2026" for a set added on 2026-12-19. */
export function franchiseBookName(setName: string, date: string) {
  return `${setName} Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1} ${date.slice(0, 4)}`;
}

export interface ApplyResult {
  ingredientsCreated: number;
  ingredientsExisting: number;
  recipesCreated: number;
  recipesSkipped: number;
  /** Recipes left alone because the store wrote or changed its own. */
  recipesKept: number;
  /** Recipes in the set that don't fit the store's ingredients. */
  recipeProblems: { name: string; reason: string }[];
  productsLinked: number;
  productsNotLinked: { description: string; reason: string }[];
  /** The recipe book the new recipes went into, or null when every recipe was already saved. */
  bookId: string | null;
  bookName: string;
}

/** Copy a set into the caller's organization and link purchased products by item number. */
export async function applyTemplate(db: Db, ctx: LocationContext, key: string, today = new Date().toISOString().slice(0, 10)): Promise<ApplyResult> {
  requirePermission(ctx, "inventory:manage");
  const [t] = await db.select().from(franchiseTemplates).where(eq(franchiseTemplates.key, key));
  if (!t || !t.active) throw new AppError("not_found", "Recipe set not found.");

  const have = new Map((await listIngredients(db, ctx, { includeInactive: true })).map((i) => [i.name.toLowerCase(), i.id]));
  let ingredientsCreated = 0;
  let ingredientsExisting = 0;
  await db.transaction(async (tx) => {
    for (const ti of t.ingredients) {
      if (have.has(ti.name.toLowerCase())) {
        ingredientsExisting++;
        continue;
      }
      try {
        const row = await createIngredient(tx, ctx, {
          name: ti.name,
          category: ti.category,
          baseUnit: ti.baseUnit,
          densityGPerMl: ti.densityGPerMl,
          eachWeightG: ti.eachWeightG,
          customUnits: ti.customUnits,
        });
        have.set(ti.name.toLowerCase(), row.id);
        ingredientsCreated++;
      } catch (e) {
        if (isAppError(e)) throw new AppError("bad_request", `${ti.name}: ${e.message}`);
        throw e;
      }
    }
  });

  const bookName = franchiseBookName(t.name, today);
  const recipes = t.recipesCsv
    ? await importRecipesCsv(db, ctx, t.recipesCsv, { name: bookName, source: "franchise" })
    : { created: 0, skipped: 0, kept: 0, problems: [], bookId: null };

  // Link purchased products whose distributor item number is in the set.
  const byItem = new Map(t.ingredients.filter((i) => i.itemNumber).map((i) => [i.itemNumber!.trim().toLowerCase(), i]));
  let productsLinked = 0;
  const productsNotLinked: ApplyResult["productsNotLinked"] = [];
  // Every category, not just food: cups, lids and portion cups are costed in drink and side recipes.
  for (const vp of await listVendorProducts(db, ctx)) {
    if (vp.ingredientId) continue;
    const ti = vp.sku ? byItem.get(vp.sku.trim().toLowerCase()) : undefined;
    if (!ti) continue;
    const ingredientId = have.get(ti.name.toLowerCase());
    if (!ingredientId) continue;
    try {
      await mapVendorProduct(db, ctx, vp.id, { ingredientId, packSize: ti.pack || vp.lastPackSize });
      productsLinked++;
    } catch (e) {
      if (!isAppError(e)) throw e;
      productsNotLinked.push({ description: vp.description ?? vp.sku ?? "Product", reason: e.message });
    }
  }

  await audit(db, ctx, "franchise_template.applied", "franchise_template", t.id, {
    key: t.key,
    version: t.version,
    ingredientsCreated,
    recipesCreated: recipes.created,
    productsLinked,
  });
  return { ingredientsCreated, ingredientsExisting, recipesCreated: recipes.created, recipesSkipped: recipes.skipped, recipesKept: recipes.kept, recipeProblems: recipes.problems, productsLinked, productsNotLinked, bookId: recipes.bookId, bookName };
}
