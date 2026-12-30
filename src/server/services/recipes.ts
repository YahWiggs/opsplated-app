import { and, asc, count, countDistinct, desc, eq, gte, ilike, inArray, isNull, lte, sql } from "drizzle-orm";
import Papa from "papaparse";
import type { Db, DbOrTx } from "@/db/client";
import { auditEvents, ingredients, itemSalesImports, salesPeriods, itemSalesLines, menuItems, modifierLines, modifiers, posAliases, recipeBooks, recipeLines, recipes, recipeVersions } from "@/db/schema";
import { NodeUsage, nodeUsageByDate } from "@/domain/inventory/prepEstimate";
import { addDays } from "@/domain/sales/sales";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { costUsage, explodeRecipe, findCycle, ItemSaleRow, RecipeBook, RecipeLineDef, RecipeVersionDef, versionOn } from "@/domain/inventory/recipes";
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
  /** Which recipe book the change goes in: an existing book, a new one by name, or (neither) the newest book. */
  book?: BookChoice;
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

async function insertVersion(tx: DbOrTx, ctx: LocationContext, def: RecipeVersionDef, version: number, notes: string | null | undefined, bookId: string) {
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
      bookId,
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
      const bookId = await bookForEdit(tx, ctx, input.book, def.effectiveFrom);
      await insertVersion(tx, ctx, def, 1, input.notes, bookId);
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
    const bookId = await bookForEdit(tx, ctx, input.book, def.effectiveFrom);
    const v = await insertVersion(tx, ctx, def, version, input.notes, bookId);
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
// Recipe books
// ---------------------------------------------------------------------------

export type BookChoice = { id: string } | { newName: string };

export const BOOK_SOURCE_LABEL: Record<string, string> = { franchise: "Franchise set", import: "CSV import", manual: "Edited by hand", existing: "Saved before books" };

async function createBookRow(tx: DbOrTx, ctx: LocationContext, input: { name: string; source: string; effectiveFrom: string }) {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new AppError("bad_request", "Give the recipe book a name.");
  const [b] = await tx
    .insert(recipeBooks)
    .values({ organizationId: ctx.organizationId, name, source: input.source, effectiveFrom: input.effectiveFrom, createdBy: ctx.userId })
    .returning();
  await audit(tx, ctx, "recipe_book.created", "recipe_book", b.id, { name, source: input.source });
  return b;
}

async function getBookRow(db: DbOrTx, ctx: LocationContext, id: string) {
  if (!ID.test(id)) throw new AppError("not_found", "Recipe book not found.");
  const [b] = await db.select().from(recipeBooks).where(and(eq(recipeBooks.id, id), eq(recipeBooks.organizationId, ctx.organizationId)));
  if (!b) throw new AppError("not_found", "Recipe book not found.");
  return b;
}

/** Book for a hand edit: the one picked, a new one by name, else the newest book (or a first "My recipes" book). */
async function bookForEdit(tx: DbOrTx, ctx: LocationContext, choice: BookChoice | undefined, effectiveFrom: string) {
  let b;
  if (choice && "id" in choice && choice.id) b = await getBookRow(tx, ctx, choice.id);
  else if (choice && "newName" in choice) b = await createBookRow(tx, ctx, { name: choice.newName, source: "manual", effectiveFrom });
  else {
    [b] = await tx.select().from(recipeBooks).where(eq(recipeBooks.organizationId, ctx.organizationId)).orderBy(desc(recipeBooks.effectiveFrom), desc(recipeBooks.createdAt)).limit(1);
    b ??= await createBookRow(tx, ctx, { name: "My recipes", source: "manual", effectiveFrom });
  }
  if (effectiveFrom < b.effectiveFrom) await tx.update(recipeBooks).set({ effectiveFrom }).where(eq(recipeBooks.id, b.id));
  return b.id;
}

/** Books, newest first, with how many recipes each one added or changed. No recipe lines or costs are read. */
export async function listRecipeBooks(db: DbOrTx, ctx: LocationContext, today: string) {
  const rows = await db
    .select({ book: recipeBooks, recipes: countDistinct(recipeVersions.recipeId) })
    .from(recipeBooks)
    .leftJoin(recipeVersions, eq(recipeVersions.bookId, recipeBooks.id))
    .where(eq(recipeBooks.organizationId, ctx.organizationId))
    .groupBy(recipeBooks.id)
    .orderBy(desc(recipeBooks.effectiveFrom), desc(recipeBooks.createdAt));
  const currentId = rows.find((r) => r.book.effectiveFrom <= today)?.book.id ?? null;
  const [loose] = await db
    .select({ n: count() })
    .from(recipeVersions)
    .where(and(eq(recipeVersions.organizationId, ctx.organizationId), isNull(recipeVersions.bookId)));
  return {
    books: rows.map((r) => ({
      ...r.book,
      recipes: Number(r.recipes),
      status: r.book.id === currentId ? ("current" as const) : r.book.effectiveFrom > today ? ("upcoming" as const) : ("past" as const),
    })),
    versionsWithoutBook: Number(loose?.n ?? 0),
  };
}

/** Small list for pickers: id, name and start date of every book. */
export async function bookChoices(db: DbOrTx, ctx: LocationContext) {
  return db
    .select({ id: recipeBooks.id, name: recipeBooks.name, effectiveFrom: recipeBooks.effectiveFrom })
    .from(recipeBooks)
    .where(eq(recipeBooks.organizationId, ctx.organizationId))
    .orderBy(desc(recipeBooks.effectiveFrom), desc(recipeBooks.createdAt));
}

type VersionHead = { id: string; recipeId: string; version: number; effectiveFrom: string; bookId: string | null };

function inUse<T extends VersionHead>(heads: T[], date: string) {
  const best = new Map<string, T>();
  for (const v of heads) {
    if (v.effectiveFrom > date) continue;
    const b = best.get(v.recipeId);
    if (!b || v.effectiveFrom > b.effectiveFrom || (v.effectiveFrom === b.effectiveFrom && v.version > b.version)) best.set(v.recipeId, v);
  }
  return best;
}

/**
 * One book's recipes. bookId "none" lists versions saved without a book. With `everything`,
 * lists every recipe in use on the book's start date instead, each with the book it came from.
 * Reads version headers only (no lines, no costs), so it stays quick with hundreds of recipes.
 */
export async function getRecipeBookDetail(db: DbOrTx, ctx: LocationContext, bookId: string, today: string, everything = false) {
  const book = bookId === "none" ? null : await getBookRow(db, ctx, bookId);
  const rs = await db.select({ id: recipes.id, name: recipes.name, kind: recipes.kind }).from(recipes).where(eq(recipes.organizationId, ctx.organizationId));
  const heads: (VersionHead & { yieldQuantity: string; yieldUnit: string })[] = await db
    .select({ id: recipeVersions.id, recipeId: recipeVersions.recipeId, version: recipeVersions.version, effectiveFrom: recipeVersions.effectiveFrom, bookId: recipeVersions.bookId, yieldQuantity: recipeVersions.yieldQuantity, yieldUnit: recipeVersions.yieldUnit })
    .from(recipeVersions)
    .where(eq(recipeVersions.organizationId, ctx.organizationId));
  const books = new Map((await bookChoices(db, ctx)).map((b) => [b.id, b.name]));
  const usingNow = inUse(heads, today);
  const rById = new Map(rs.map((r) => [r.id, r]));
  const picked = everything && book ? [...inUse(heads, book.effectiveFrom).values()] : heads.filter((v) => v.bookId === (book?.id ?? null));
  const rows = picked
    .map((v) => {
      const r = rById.get(v.recipeId)!;
      const now = usingNow.get(v.recipeId);
      const status = now?.id === v.id ? "in use" : v.effectiveFrom > today ? "upcoming" : "replaced";
      return { recipeId: r.id, name: r.name, kind: r.kind, version: v.version, effectiveFrom: v.effectiveFrom, yieldQuantity: v.yieldQuantity, yieldUnit: v.yieldUnit, status, replacedBy: status === "replaced" && now ? now.version : null, bookId: v.bookId, bookName: v.bookId ? books.get(v.bookId) ?? null : null };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);
  return { book, rows };
}

export async function updateRecipeBook(db: DbOrTx, ctx: LocationContext, bookId: string, input: { name: string; notes?: string | null }) {
  requirePermission(ctx, "inventory:manage");
  const b = await getBookRow(db, ctx, bookId);
  const name = input.name?.trim().slice(0, 120);
  if (!name) throw new AppError("bad_request", "Give the recipe book a name.");
  await db.update(recipeBooks).set({ name, notes: input.notes?.trim() || null }).where(eq(recipeBooks.id, b.id));
  await audit(db, ctx, "recipe_book.renamed", "recipe_book", b.id, { from: b.name, to: name });
}

/** Find recipes by name without loading the whole book. */
export async function searchRecipes(db: DbOrTx, ctx: LocationContext, q: string) {
  const term = q.trim().slice(0, 80);
  if (!term) return [];
  return db
    .select({ id: recipes.id, name: recipes.name, kind: recipes.kind })
    .from(recipes)
    .where(and(eq(recipes.organizationId, ctx.organizationId), ilike(recipes.name, `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)))
    .orderBy(asc(recipes.name))
    .limit(50);
}

/** Menu recipe names for menu item pickers. */
export async function menuRecipeNames(db: DbOrTx, ctx: LocationContext) {
  return db
    .select({ id: recipes.id, name: recipes.name })
    .from(recipes)
    .where(and(eq(recipes.organizationId, ctx.organizationId), eq(recipes.kind, "menu")))
    .orderBy(asc(recipes.name));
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

/** Recipes someone at this company wrote or changed: hand edits, and versions from their own CSV imports. */
async function ownRecipeIds(tx: DbOrTx, ctx: LocationContext) {
  const edited = await tx
    .selectDistinct({ id: auditEvents.entityId })
    .from(auditEvents)
    .where(and(eq(auditEvents.organizationId, ctx.organizationId), inArray(auditEvents.action, ["recipe.created", "recipe.version_added"])));
  const imported = await tx
    .selectDistinct({ id: recipeVersions.recipeId })
    .from(recipeVersions)
    .innerJoin(recipeBooks, eq(recipeBooks.id, recipeVersions.bookId))
    .where(and(eq(recipeVersions.organizationId, ctx.organizationId), eq(recipeBooks.source, "import")));
  return new Set([...edited, ...imported].map((r) => r.id));
}

export const MAX_RECIPE_CSV_LINES = 5000;

/**
 * Import recipes from CSV. Each (recipe, effective_from) group becomes one version. Unknown
 * ingredients are errors, never created silently.
 *
 * A store's own file is all or nothing. A franchise set is not: recipes the store wrote or changed
 * itself are kept as they are, and one that doesn't fit the store's ingredients (say, a unit it
 * doesn't have) is reported in `problems` while the rest are added.
 */
export async function importRecipesCsv(db: Db, ctx: LocationContext, text: string, into: { name?: string; source?: "import" | "franchise" } = {}) {
  requirePermission(ctx, "inventory:manage");
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  const missingCols = RECIPE_CSV_COLUMNS.filter((c) => c !== "usable_yield" && !parsed.meta.fields?.includes(c));
  if (missingCols.length) throw new AppError("bad_request", `Missing columns: ${missingCols.join(", ")}.`);
  if (parsed.data.length > MAX_RECIPE_CSV_LINES) throw new AppError("bad_request", "Import up to 5,000 lines at a time.");
  const franchise = into.source === "franchise";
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
    const added = new Set<string>();
    // Create recipe identities first so prep recipes can be referenced by name in the same file.
    for (const g of groups.values()) {
      if (!recipeBy.has(g.name.toLowerCase())) {
        if (!["menu", "prep"].includes(g.kind)) throw new AppError("bad_request", `${g.name}: kind must be menu or prep.`);
        const [r] = await tx.insert(recipes).values({ organizationId: ctx.organizationId, name: g.name, kind: g.kind as "menu" | "prep" }).returning();
        recipeBy.set(g.name.toLowerCase(), r);
        added.add(r.id);
      }
    }
    // Prep recipes first (in date order) so menu recipes that use them validate.
    const ordered = [...groups.values()].sort((a, b) => (a.kind === b.kind ? a.effectiveFrom.localeCompare(b.effectiveFrom) : a.kind === "prep" ? -1 : 1));
    const own = franchise ? await ownRecipeIds(tx, ctx) : new Set<string>();
    const nameOf = new Map([...recipeBy.values()].map((r) => [r.id, r.name]));
    const known = new Set(nameOf.keys());
    // Read once and kept up to date below: reading it again for every recipe moves hundreds of megabytes for a full set.
    const book = await loadRecipeBook(tx, ctx);
    const linked = new Set<string>();
    const problems: { name: string; reason: string }[] = [];
    let created = 0;
    let skipped = 0;
    let kept = 0;
    let bookId: string | null = null;
    let bookFrom: string | null = null;
    for (const g of ordered) {
      const r = recipeBy.get(g.name.toLowerCase())!;
      if (book.versions.some((v) => v.recipeId === r.id && v.effectiveFrom === g.effectiveFrom)) {
        skipped++;
        continue;
      }
      if (own.has(r.id)) {
        kept++;
        continue;
      }
      const version = Math.max(0, ...book.versions.filter((v) => v.recipeId === r.id).map((v) => v.version)) + 1;
      let def: RecipeVersionDef;
      try {
        const lines: RecipeLineInput[] = g.lines.map((l) => {
          const target = l.type === "recipe" ? recipeBy.get(l.item.toLowerCase())?.id : ingBy.get(l.item.toLowerCase());
          if (!target) throw new AppError("bad_request", `Row ${l.row}: no ${l.type === "recipe" ? "prep recipe" : "ingredient"} called "${l.item}". Add it first.`);
          return l.type === "recipe"
            ? { subRecipeId: target, quantity: l.quantity, unit: l.unit, trimYield: l.trim || null }
            : { ingredientId: target, quantity: l.quantity, unit: l.unit, trimYield: l.trim || null };
        });
        def = validateVersion(book, r.id, { effectiveFrom: g.effectiveFrom, yieldQuantity: g.yieldQuantity, yieldUnit: g.yieldUnit, lines }, known);
        checkExplodes(book, def, version);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const reason = e.message.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => nameOf.get(id) ?? id);
        if (!franchise) throw new AppError("bad_request", `${g.name} (${g.effectiveFrom}): ${reason}`);
        problems.push({ name: g.name, reason });
        continue;
      }
      // The book is made on the first new version, so re-importing a file that adds nothing leaves no empty book.
      // More of the same franchise set goes into the book it already has.
      if (!bookId && franchise && into.name) {
        const [same] = await tx
          .select({ id: recipeBooks.id, effectiveFrom: recipeBooks.effectiveFrom })
          .from(recipeBooks)
          .where(and(eq(recipeBooks.organizationId, ctx.organizationId), eq(recipeBooks.source, "franchise"), eq(recipeBooks.name, into.name.trim())))
          .limit(1);
        if (same) [bookId, bookFrom] = [same.id, same.effectiveFrom];
      }
      bookId ??= (await createBookRow(tx, ctx, { name: into.name?.trim() || `Recipe import ${new Date().toISOString().slice(0, 10)}`, source: into.source ?? "import", effectiveFrom: def.effectiveFrom })).id;
      if (!bookFrom || def.effectiveFrom < bookFrom) bookFrom = def.effectiveFrom;
      await insertVersion(tx, ctx, def, version, null, bookId);
      book.versions.push({ ...def, version });
      if (added.has(r.id) && r.kind === "menu" && !linked.has(r.id)) {
        await linkMenuItem(tx, ctx, r.name, r.id);
        linked.add(r.id);
      }
      created++;
    }
    if (bookId && bookFrom) await tx.update(recipeBooks).set({ effectiveFrom: bookFrom }).where(eq(recipeBooks.id, bookId));
    // Recipes that didn't fit leave nothing behind.
    const withVersions = new Set(book.versions.map((v) => v.recipeId));
    const empty = [...added].filter((id) => !withVersions.has(id));
    if (empty.length) await tx.delete(recipes).where(inArray(recipes.id, empty));
    await audit(tx, ctx, "recipe.imported", "recipe", ctx.organizationId, { created, skipped, kept, problems: problems.length, bookId });
    return { created, skipped, kept, problems, bookId };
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

/**
 * Usage of every ingredient, recipe and menu item per business date, from the item sales
 * (product mix) of approved imports between two dates.
 *
 * Per-day lines are used as is. Period totals (a 15-day product mix with no dates) are spread
 * over the period's days in proportion to each day's net sales, or evenly when daily sales
 * are missing, so weekday patterns still come through.
 */
export async function salesNodeUsage(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  const imports = await db
    .select({ id: itemSalesImports.id, startDate: itemSalesImports.startDate, endDate: itemSalesImports.endDate })
    .from(itemSalesImports)
    .where(and(eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.active, true), lte(itemSalesImports.startDate, to), gte(itemSalesImports.endDate, from)));
  const empty = { usage: new Map<string, NodeUsage>(), book: await loadRecipeBook(db, ctx) };
  if (!imports.length) return empty;
  const lines = await db
    .select({ importId: itemSalesLines.importId, businessDate: itemSalesLines.businessDate, alias: itemSalesLines.alias, rawName: itemSalesLines.rawName, quantity: itemSalesLines.quantity, preparedVoids: itemSalesLines.preparedVoids })
    .from(itemSalesLines)
    .where(inArray(itemSalesLines.importId, imports.map((i) => i.id)));
  const names = await resolvePosNames(db, ctx);
  const book = empty.book;
  const items = await db.select({ id: menuItems.id, recipeId: menuItems.recipeId }).from(menuItems).where(eq(menuItems.organizationId, ctx.organizationId));
  const mods = await db.select().from(modifiers).where(eq(modifiers.organizationId, ctx.organizationId));
  const mlines = mods.length ? await db.select().from(modifierLines).where(inArray(modifierLines.modifierId, mods.map((m) => m.id))) : [];
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const modMap = new Map(mods.map((m) => [m.id, { id: m.id, lines: mlines.filter((l) => l.modifierId === m.id) }]));
  const toRow = (l: (typeof lines)[number], date: string): ItemSaleRow | null => {
    const t = names.get(l.alias);
    if (t?.ignored) return null;
    return { businessDate: date, menuItemId: t?.menuItemId ?? null, modifierId: t?.modifierId ?? null, rawName: l.rawName, quantity: l.quantity, preparedVoids: l.preparedVoids };
  };

  // Per-day lines.
  const dated = lines.flatMap((l) => (l.businessDate && l.businessDate >= from && l.businessDate <= to ? [toRow(l, l.businessDate)].filter((r): r is ItemSaleRow => !!r) : []));
  const usage = nodeUsageByDate(dated, book, itemMap, modMap);

  // Period totals, spread over their days by daily net sales.
  const periodImports = imports.filter((i) => lines.some((l) => l.importId === i.id && !l.businessDate));
  if (periodImports.length) {
    const first = periodImports.reduce((m, i) => (i.startDate < m ? i.startDate : m), from);
    const last = periodImports.reduce((m, i) => (i.endDate > m ? i.endDate : m), to);
    const daily = await db
      .select({ date: salesPeriods.startDate, netSales: salesPeriods.netSales })
      .from(salesPeriods)
      .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.active, true), eq(salesPeriods.granularity, "daily"), sql`${salesPeriods.startDate} = ${salesPeriods.endDate}`, gte(salesPeriods.startDate, first), lte(salesPeriods.startDate, last)));
    const salesOn = new Map(daily.flatMap((d) => (d.netSales !== null ? [[d.date, D(d.netSales)] as const] : [])));
    for (const imp of periodImports) {
      const rows = lines.flatMap((l) => (l.importId === imp.id && !l.businessDate ? [toRow(l, imp.endDate)].filter((r): r is ItemSaleRow => !!r) : []));
      const total = nodeUsageByDate(rows, book, itemMap, modMap).get(imp.endDate);
      if (!total) continue;
      const days: string[] = [];
      for (let d = imp.startDate; d <= imp.endDate; d = addDays(d, 1)) days.push(d);
      const allSales = days.every((d) => salesOn.has(d));
      const sum = allSales ? days.reduce((acc, d) => acc.plus(salesOn.get(d)!), D(0)) : D(0);
      for (const d of days) {
        if (d < from || d > to) continue;
        const share = allSales && sum.gt(0) ? salesOn.get(d)!.div(sum) : D(1).div(days.length);
        let day = usage.get(d);
        if (!day) usage.set(d, (day = new Map()));
        for (const [k, q] of total) day.set(k, (day.get(k) ?? D(0)).plus(q.times(share)));
      }
    }
  }
  return { usage, book };
}
