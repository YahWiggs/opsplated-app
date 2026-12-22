import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import Papa from "papaparse";
import type { Db, DbOrTx } from "@/db/client";
import { auditEvents, franchiseTemplates, ingredients, recipeLines, recipes, recipeVersions, vendorProducts, type FranchiseTemplateIngredient } from "@/db/schema";
import { explodeRecipe, RecipeBook, RecipeVersionDef } from "@/domain/inventory/recipes";
import { BaseUnit, IngredientUnits, normalizeUnit, packBaseQuantity, parsePackSize } from "@/domain/inventory/units";
import { LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { isPlatformAdmin, parseCsv } from "./franchiseTemplates";
import { MAX_RECIPE_CSV_LINES, RECIPE_CSV_COLUMNS } from "./recipes";

/**
 * Keeps a franchise recipe set up to date from its source store: once a week, ingredients and
 * recipes added in that store are added to the set. Only additions travel. An item already in the
 * set is never changed or removed here, because other stores' food cost is built on it.
 *
 * The set goes to other companies, so only the item itself is copied: no prices, vendor names,
 * storage areas, counts or notes.
 */

const DAY = 24 * 60 * 60 * 1000;
const SYNC_EVERY = 7 * DAY;

export interface SyncResult {
  ingredients: string[];
  recipes: string[];
  /** What could not be added and why, or null. */
  note: string | null;
}

const lower = (s: string) => s.trim().toLowerCase();

const setUnits = (i: FranchiseTemplateIngredient): IngredientUnits => ({
  baseUnit: i.baseUnit as BaseUnit,
  densityGPerMl: i.densityGPerMl,
  eachWeightG: i.eachWeightG,
  customUnits: i.customUnits,
});

type SourceIngredient = typeof ingredients.$inferSelect;
type SourceRecipe = { id: string; name: string; kind: "menu" | "prep"; versions: (typeof recipeVersions.$inferSelect & { lines: (typeof recipeLines.$inferSelect)[] })[] };

/** New recipes with every version, plus any prep recipe they use that the set doesn't have. */
async function newRecipes(tx: DbOrTx, organizationId: string, inSet: Set<string>) {
  const all = await tx.select({ id: recipes.id, name: recipes.name, kind: recipes.kind, active: recipes.active }).from(recipes).where(eq(recipes.organizationId, organizationId));
  const byId = new Map(all.map((r) => [r.id, r]));
  const out = new Map<string, SourceRecipe>();
  let batch = all.filter((r) => r.active && !inSet.has(lower(r.name)));
  while (batch.length) {
    const versions = await tx.select().from(recipeVersions).where(inArray(recipeVersions.recipeId, batch.map((r) => r.id))).orderBy(asc(recipeVersions.effectiveFrom));
    const lines = versions.length ? await tx.select().from(recipeLines).where(inArray(recipeLines.versionId, versions.map((v) => v.id))).orderBy(asc(recipeLines.lineNumber)) : [];
    for (const r of batch) {
      out.set(r.id, { ...r, versions: versions.filter((v) => v.recipeId === r.id).map((v) => ({ ...v, lines: lines.filter((l) => l.versionId === v.id) })) });
    }
    const used = new Set(lines.flatMap((l) => (l.subRecipeId ? [l.subRecipeId] : [])));
    batch = [...used].map((id) => byId.get(id)!).filter((r) => !out.has(r.id) && !inSet.has(lower(r.name)));
  }
  return { found: [...out.values()].filter((r) => r.versions.length), nameOf: new Map(all.map((r) => [r.id, r.name])) };
}

/** The distributor item number and pack a store's purchases would match, if one is linked and its pack size reads back the same. */
function purchasedAs(products: (typeof vendorProducts.$inferSelect)[], ing: IngredientUnits, taken: Set<string>) {
  for (const p of products) {
    if (!p.sku || taken.has(lower(p.sku)) || !p.packQuantity || !p.packUnit || !p.baseQuantityPerPack) continue;
    const q = Number(p.packQuantity);
    const pack = p.packUnit.startsWith("#") ? `${q}/${p.packUnit}` : `${q} ${p.packUnit}`;
    const parsed = parsePackSize(pack);
    const base = parsed && packBaseQuantity(parsed, ing);
    if (!base?.ok || base.value.div(p.baseQuantityPerPack).minus(1).abs().gt(0.001)) continue;
    return { itemNumber: p.sku.trim(), pack };
  }
  return { itemNumber: null, pack: null };
}

/** The whole set as a recipe book keyed by lower-case name, to check recipes against the set rather than against the source store. */
function bookOf(ings: FranchiseTemplateIngredient[], rows: Record<string, string>[]): RecipeBook {
  const versions = new Map<string, RecipeVersionDef>();
  for (const r of rows) {
    const key = `${lower(r.recipe)}|${r.effective_from}`;
    const v = versions.get(key) ?? { recipeId: lower(r.recipe), version: 1, effectiveFrom: r.effective_from, yieldQuantity: r.yield_quantity || "1", yieldUnit: normalizeUnit(r.yield_unit || "portion"), lines: [] };
    const isRecipe = lower(r.item_type || "ingredient") === "recipe";
    v.lines.push({ ingredientId: isRecipe ? null : lower(r.item), subRecipeId: isRecipe ? lower(r.item) : null, quantity: r.quantity, unit: normalizeUnit(r.unit), trimYield: r.usable_yield || "1" });
    versions.set(key, v);
  }
  return { versions: [...versions.values()], ingredients: new Map(ings.map((i) => [lower(i.name), { ...setUnits(i), name: i.name }])) };
}

export async function syncTemplate(db: Db, templateId: string, now = new Date(), actorUserId: string | null = null): Promise<SyncResult> {
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(franchiseTemplates).where(eq(franchiseTemplates.id, templateId)).for("update");
    if (!t?.sourceOrganizationId) throw new AppError("bad_request", "This recipe set has no source store.");
    const orgId = t.sourceOrganizationId;
    const notes: string[] = [];
    const source = await tx.select().from(ingredients).where(eq(ingredients.organizationId, orgId)).orderBy(asc(ingredients.createdAt));
    const sourceIds = new Set(source.map((i) => i.id));
    const setIngs = t.ingredients.map((i) => ({ ...i, customUnits: { ...i.customUnits } }));

    // Match the store's ingredients to the set by where they came from, then by name.
    const entryOf = new Map<string, FranchiseTemplateIngredient>();
    for (const e of setIngs) if (e.sourceId && sourceIds.has(e.sourceId)) entryOf.set(e.sourceId, e);
    const byName = new Map(setIngs.map((e) => [lower(e.name), e]));
    const unmatched: SourceIngredient[] = [];
    for (const i of source) {
      if (entryOf.has(i.id)) continue;
      const e = byName.get(lower(i.name));
      if (!e) unmatched.push(i);
      else if (e.sourceId && sourceIds.has(e.sourceId)) notes.push(`${i.name}: the set already has a different ingredient with this name.`);
      else {
        e.sourceId = i.id;
        entryOf.set(i.id, e);
      }
    }

    const rows = parseCsv(t.recipesCsv).data;
    const { found, nameOf } = await newRecipes(tx, orgId, new Set(rows.map((r) => lower(r.recipe ?? ""))));
    const used = new Set(found.flatMap((r) => r.versions.flatMap((v) => v.lines.flatMap((l) => (l.ingredientId ? [l.ingredientId] : [])))));

    const adding = unmatched.filter((i) => i.active || used.has(i.id));
    const products = adding.length
      ? await tx.select().from(vendorProducts).where(and(eq(vendorProducts.organizationId, orgId), inArray(vendorProducts.ingredientId, adding.map((i) => i.id)))).orderBy(desc(vendorProducts.updatedAt))
      : [];
    const taken = new Set(setIngs.flatMap((e) => (e.itemNumber ? [lower(e.itemNumber)] : [])));
    for (const i of adding) {
      const e: FranchiseTemplateIngredient = { name: i.name, category: i.category, baseUnit: i.baseUnit, densityGPerMl: i.densityGPerMl, eachWeightG: i.eachWeightG, customUnits: { ...i.customUnits }, itemNumber: null, pack: null, sourceId: i.id };
      Object.assign(e, purchasedAs(products.filter((p) => p.ingredientId === i.id), setUnits(e), taken));
      if (e.itemNumber) taken.add(lower(e.itemNumber));
      setIngs.push(e);
      entryOf.set(i.id, e);
    }

    // A new recipe may use a unit the store gave an older ingredient since. Fill in what the set lacks, never replace a value.
    let filled = false;
    for (const i of source) {
      const e = entryOf.get(i.id);
      if (!e || !used.has(i.id) || e.baseUnit !== i.baseUnit) continue;
      const before = JSON.stringify(e);
      e.densityGPerMl ??= i.densityGPerMl;
      e.eachWeightG ??= i.eachWeightG;
      e.customUnits = { ...i.customUnits, ...e.customUnits };
      if (JSON.stringify(e) !== before) filled = true;
    }

    const rowsOf = (r: SourceRecipe) =>
      r.versions.flatMap((v) =>
        v.lines.map((l) => ({
          recipe: r.name,
          kind: r.kind as string,
          effective_from: v.effectiveFrom,
          yield_quantity: String(Number(v.yieldQuantity)),
          yield_unit: v.yieldUnit,
          item_type: l.ingredientId ? "ingredient" : "recipe",
          item: l.ingredientId ? (entryOf.get(l.ingredientId)?.name ?? "") : nameOf.get(l.subRecipeId!)!,
          quantity: String(Number(l.quantity)),
          unit: l.unit,
          usable_yield: Number(l.trimYield) === 1 ? "" : String(Number(l.trimYield)),
        })),
      );
    // One recipe that doesn't work would spoil the set for new signups, so leave it out, and anything that uses it.
    let good = found;
    for (;;) {
      const book = bookOf(setIngs, [...rows, ...good.flatMap(rowsOf)]);
      const failed = new Map<string, string>();
      for (const r of good) {
        const error = r.versions.map((v) => explodeRecipe(book, lower(r.name), v.effectiveFrom).errors[0]).find(Boolean);
        if (error) failed.set(r.id, error);
      }
      if (!failed.size) break;
      for (const r of good) if (failed.has(r.id)) notes.push(`${r.name}: ${failed.get(r.id)}`);
      good = good.filter((r) => !failed.has(r.id));
    }

    const newRows = good.flatMap(rowsOf);
    if (rows.length + newRows.length > MAX_RECIPE_CSV_LINES) throw new AppError("bad_request", `A recipe set can have up to ${MAX_RECIPE_CSV_LINES.toLocaleString("en-US")} lines, and these recipes would go past that.`);
    const header = t.recipesCsv.trim() ? t.recipesCsv.replace(/\s*$/, "\r\n") : `${RECIPE_CSV_COLUMNS.join(",")}\r\n`;
    // Append in the file's own column order.
    const columns = parseCsv(header).meta.fields!;
    const recipesCsv = newRows.length ? `${header}${Papa.unparse(newRows, { columns, header: false })}\r\n` : t.recipesCsv;

    const note = notes.length ? `Not added: ${notes.slice(0, 10).join(" ")}` : null;
    const changed = adding.length > 0 || good.length > 0 || filled;
    await tx
      .update(franchiseTemplates)
      .set({
        ingredients: setIngs,
        syncedAt: now,
        syncNote: note,
        ...(changed ? { recipesCsv, recipeCount: new Set([...rows, ...newRows].map((r) => lower(r.recipe ?? ""))).size, version: t.version + 1, updatedAt: now } : {}),
      })
      .where(eq(franchiseTemplates.id, t.id));
    const result = { ingredients: adding.map((i) => i.name), recipes: good.map((r) => r.name), note };
    if (changed) {
      await tx.insert(auditEvents).values({ organizationId: orgId, actorUserId, action: "franchise_template.synced", entityType: "franchise_template", entityId: t.id, data: { key: t.key, version: t.version + 1, ...result } });
    }
    return result;
  });
}

/**
 * Weekly check, called by the jobs timer as often as it likes: one small query unless a set is due.
 * A failed check is tried again the next day.
 */
export async function syncDueTemplates(db: Db, now = new Date()): Promise<number> {
  const due = await db
    .update(franchiseTemplates)
    .set({ syncedAt: now })
    .where(
      and(
        eq(franchiseTemplates.active, true),
        isNotNull(franchiseTemplates.sourceOrganizationId),
        or(isNull(franchiseTemplates.syncedAt), lte(franchiseTemplates.syncedAt, new Date(now.getTime() - SYNC_EVERY))),
      ),
    )
    .returning({ id: franchiseTemplates.id, key: franchiseTemplates.key });
  let done = 0;
  for (const t of due) {
    try {
      const r = await syncTemplate(db, t.id, now);
      console.log(`[franchise-sync] ${t.key}: added ${r.ingredients.length} ingredients, ${r.recipes.length} recipes${r.note ? `. ${r.note}` : ""}`);
      done++;
    } catch (e) {
      console.error(`[franchise-sync] ${t.key} failed`, e);
      const reason = e instanceof AppError ? e.message : "Something went wrong.";
      await db
        .update(franchiseTemplates)
        .set({ syncedAt: new Date(now.getTime() - SYNC_EVERY + DAY), syncNote: `The last weekly check failed and will be tried again in a day. ${reason}` })
        .where(eq(franchiseTemplates.id, t.id));
    }
  }
  return done;
}

export async function shareAdditionsNow(db: Db, ctx: LocationContext, key: string) {
  requirePermission(ctx, "inventory:manage");
  if (!isPlatformAdmin(ctx.userId)) throw new AppError("forbidden", "Only platform admins can change franchise recipe sets.");
  const [t] = await db.select({ id: franchiseTemplates.id }).from(franchiseTemplates).where(and(eq(franchiseTemplates.key, key), eq(franchiseTemplates.sourceOrganizationId, ctx.organizationId)));
  if (!t) throw new AppError("not_found", "This store is not the source of that recipe set.");
  return syncTemplate(db, t.id, new Date(), ctx.userId);
}
