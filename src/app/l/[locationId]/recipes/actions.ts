"use server";
import { refresh } from "next/cache";
import { isAppError } from "@/server/errors";
import { addRecipeVersion, createMenuItem, createModifier, createRecipe, RecipeVersionInput, setMenuItemRecipe, updateRecipeBook } from "@/server/services/recipes";
import { applyTemplate } from "@/server/services/franchiseTemplates";
import { shareAdditionsNow } from "@/server/services/franchiseSync";
import { requireLocationCtx } from "@/server/session";

export type RecipeActionResult = { ok: true; id?: string; message?: string } | { ok: false; message: string } | null;

function fail(e: unknown): RecipeActionResult {
  if (isAppError(e)) return { ok: false, message: e.message };
  throw e;
}

export async function createRecipeAction(locationId: string, input: { name: string; kind: "menu" | "prep" } & RecipeVersionInput): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const r = await createRecipe(db, ctx, input);
    refresh();
    return { ok: true, id: r.id };
  } catch (e) {
    return fail(e);
  }
}

export async function addVersionAction(locationId: string, recipeId: string, input: RecipeVersionInput): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const v = await addRecipeVersion(db, ctx, recipeId, input);
    refresh();
    return { ok: true, id: recipeId, message: `Saved version ${v.version}, starting ${v.effectiveFrom}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function createModifierAction(locationId: string, input: { name: string; lines: { ingredientId: string; quantity: string; unit: string }[] }): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await createModifier(db, ctx, input);
    refresh();
    return { ok: true, message: `Added ${input.name}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function createMenuItemAction(locationId: string, _p: RecipeActionResult, form: FormData): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await createMenuItem(db, ctx, { name: String(form.get("name") ?? ""), recipeId: String(form.get("recipeId") ?? "") || null, salesCategory: String(form.get("salesCategory") ?? "food") });
    refresh();
    return { ok: true, message: "Added." };
  } catch (e) {
    return fail(e);
  }
}

export async function setMenuItemRecipeAction(locationId: string, menuItemId: string, recipeId: string | null): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await setMenuItemRecipe(db, ctx, menuItemId, recipeId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function applyFranchiseTemplateAction(locationId: string, key: string): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const r = await applyTemplate(db, ctx, key);
    refresh();
    const parts = [
      `Added ${r.ingredientsCreated} ingredients${r.ingredientsExisting ? ` (${r.ingredientsExisting} you already had)` : ""}`,
      `${r.recipesCreated} recipes${r.recipesSkipped ? ` (${r.recipesSkipped} already saved)` : ""}`,
      `linked ${r.productsLinked} purchased products`,
    ];
    const book = r.bookId ? ` The new recipes are in the “${r.bookName}” book.` : "";
    const notLinked = r.productsNotLinked.length ? ` ${r.productsNotLinked.length} products need linking by hand: ${r.productsNotLinked.slice(0, 5).map((p) => `${p.description} (${p.reason})`).join("; ")}.` : "";
    const kept = r.recipesKept ? ` Kept your own version of ${r.recipesKept} recipe${r.recipesKept === 1 ? "" : "s"}.` : "";
    const problems = r.recipeProblems.length
      ? ` ${r.recipeProblems.length} recipe${r.recipeProblems.length === 1 ? "" : "s"} couldn't be added: ${r.recipeProblems.slice(0, 5).map((p) => `${p.name} (${p.reason})`).join("; ")}.`
      : "";
    return { ok: true, message: parts.join(", ") + "." + book + kept + problems + notLinked };
  } catch (e) {
    return fail(e);
  }
}

/** Platform admin, from the set's source store: add new ingredients and recipes to the set without waiting for the weekly check. */
export async function shareAdditionsAction(locationId: string, key: string): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const r = await shareAdditionsNow(db, ctx, key);
    refresh();
    const added = r.ingredients.length + r.recipes.length;
    return {
      ok: true,
      message: (added ? `Added ${r.ingredients.length} ingredients and ${r.recipes.length} recipes to the set.` : "The set already has everything from this store.") + (r.note ? ` ${r.note}` : ""),
    };
  } catch (e) {
    return fail(e);
  }
}

export async function updateRecipeBookAction(locationId: string, bookId: string, input: { name: string; notes: string }): Promise<RecipeActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await updateRecipeBook(db, ctx, bookId, input);
    refresh();
    return { ok: true, message: "Saved." };
  } catch (e) {
    return fail(e);
  }
}
