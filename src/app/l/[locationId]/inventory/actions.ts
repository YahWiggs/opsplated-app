"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { isAppError } from "@/server/errors";
import { approveCount, CountEntryInput, CountType, createCountSession, saveCountEntries, voidCount } from "@/server/services/counts";
import { createIngredient, IngredientInput, mapVendorProduct, updateIngredient } from "@/server/services/inventory";
import { addBottledDrinks } from "@/server/services/bottledDrinks";
import { requireLocationCtx } from "@/server/session";

export type ActionResult = { ok: true; message?: string; data?: unknown } | { ok: false; message: string; details?: unknown } | null;

function fail(e: unknown): ActionResult {
  if (isAppError(e)) return { ok: false, message: e.message, details: e.details };
  throw e;
}

function ingredientFrom(form: FormData): IngredientInput {
  const custom: Record<string, string> = {};
  const names = form.getAll("customName").map(String);
  const sizes = form.getAll("customSize").map(String);
  names.forEach((n, i) => {
    if (n.trim() && sizes[i]?.trim()) custom[n.trim()] = sizes[i].trim();
  });
  return {
    name: String(form.get("name") ?? ""),
    category: String(form.get("category") ?? "food"),
    baseUnit: String(form.get("baseUnit") ?? ""),
    displayUnit: String(form.get("displayUnit") ?? "") || null,
    densityGPerMl: String(form.get("densityGPerMl") ?? "") || null,
    eachWeightG: String(form.get("eachWeightG") ?? "") || null,
    storageArea: String(form.get("storageArea") ?? "") || null,
    active: form.get("active") === null ? true : form.get("active") === "on",
    customUnits: custom,
  };
}

export async function createIngredientAction(locationId: string, _p: ActionResult, form: FormData): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const row = await createIngredient(db, ctx, ingredientFrom(form));
    refresh();
    return { ok: true, message: `Added ${row.name}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function updateIngredientAction(locationId: string, id: string, _p: ActionResult, form: FormData): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const input = ingredientFrom(form);
    input.active = form.get("active") === "on";
    const r = await updateIngredient(db, ctx, id, input);
    refresh();
    return { ok: true, message: r.conversionsChanged ? "Saved. Conversions changed: re-check case sizes for this item's products." : "Saved." };
  } catch (e) {
    return fail(e);
  }
}

export async function mapProductAction(locationId: string, productId: string, _p: ActionResult, form: FormData): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const ingredientId = String(form.get("ingredientId") ?? "") || null;
    const r = await mapVendorProduct(db, ctx, productId, {
      ingredientId,
      packSize: String(form.get("packSize") ?? "") || null,
      perPackQuantity: String(form.get("perPackQuantity") ?? "") || null,
      perPackUnit: String(form.get("perPackUnit") ?? "") || null,
      catchWeight: form.get("catchWeight") === "on",
    });
    refresh();
    return { ok: true, message: ingredientId ? `Linked. ${r.reposted} past deliveries added to stock.` : "Unlinked." };
  } catch (e) {
    return fail(e);
  }
}

export async function createCountAction(locationId: string, _p: ActionResult, form: FormData): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:count");
  let id: string;
  try {
    const s = await createCountSession(db, ctx, {
      type: String(form.get("type")) as CountType,
      businessDate: String(form.get("businessDate") ?? ""),
      ingredientIds: form.getAll("ingredientIds").map(String),
      notes: String(form.get("notes") ?? "") || null,
    });
    id = s.id;
  } catch (e) {
    return fail(e);
  }
  redirect(`/l/${locationId}/inventory/counts/${id}`);
}

export async function saveCountAction(locationId: string, sessionId: string, entries: CountEntryInput[]): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:count");
  try {
    const r = await saveCountEntries(db, ctx, sessionId, entries);
    refresh();
    if (r.errors.length) return { ok: false, message: `${r.errors.length} line${r.errors.length === 1 ? "" : "s"} need fixing.`, details: r.errors };
    return { ok: true, message: `Saved ${r.saved} line${r.saved === 1 ? "" : "s"}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function approveCountAction(locationId: string, sessionId: string, expectedVersion: number): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:approve");
  try {
    const r = await approveCount(db, ctx, sessionId, { expectedVersion });
    refresh();
    return { ok: true, data: r.summary };
  } catch (e) {
    return fail(e);
  }
}

export async function voidCountAction(locationId: string, sessionId: string, reason: string): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:approve");
  try {
    await voidCount(db, ctx, sessionId, reason);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addBottledDrinksAction(locationId: string, _p: ActionResult): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const r = await addBottledDrinks(db, ctx);
    refresh();
    const parts = [
      r.ingredientsCreated.length ? `Added ${r.ingredientsCreated.length} drinks` : "All drinks were already on the list",
      `${r.posNamesLinked.length} POS names now use them`,
    ];
    return { ok: true, message: `${parts.join("; ")}.`, data: r };
  } catch (e) {
    return fail(e);
  }
}
