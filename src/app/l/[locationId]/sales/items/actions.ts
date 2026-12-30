"use server";
import { refresh } from "next/cache";
import { isAppError } from "@/server/errors";
import { approveItemSales, deleteItemSales, rejectItemSales } from "@/server/services/itemSales";
import { createMenuItemsForPosNames, ignorePosNames, mapPosName } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { getStorage } from "@/server/storage";

export type ItemActionResult = { ok: true } | { ok: false; message: string; details?: unknown } | null;

function fail(e: unknown): ItemActionResult {
  if (isAppError(e)) return { ok: false, message: e.message, details: e.details };
  throw e;
}

export async function mapNameAction(locationId: string, rawName: string, target: string): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    const [type, id] = target.split(":");
    await mapPosName(db, ctx, rawName, type === "menu" ? { menuItemId: id } : type === "modifier" ? { modifierId: id } : { ignored: true });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function approveItemSalesAction(locationId: string, id: string, expectedVersion: number, replace: boolean): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "sales:approve");
  try {
    await approveItemSales(db, ctx, id, { expectedVersion, replaceOverlapping: replace });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function rejectItemSalesAction(locationId: string, id: string): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "sales:approve");
  try {
    await rejectItemSales(db, ctx, id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function createMenuItemsAction(locationId: string, rawNames: string[]): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await createMenuItemsForPosNames(db, ctx, rawNames);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function ignoreNamesAction(locationId: string, rawNames: string[]): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  try {
    await ignorePosNames(db, ctx, rawNames);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteItemSalesAction(locationId: string, id: string): Promise<ItemActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "sales:import");
  try {
    await deleteItemSales(db, getStorage(), ctx, id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
