"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { isAppError } from "@/server/errors";
import { approveSalesReport, backfillCheckCounts, deleteSalesReport, enterSalesManually, rejectSalesReport } from "@/server/services/sales";
import { getStorage } from "@/server/storage";
import { requireLocationCtx } from "@/server/session";

export type SalesActionResult = { ok: true } | { ok: false; message: string; details?: unknown } | null;

export async function manualSalesAction(locationId: string, _prev: SalesActionResult, form: FormData): Promise<SalesActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "sales:import");
  const s = (k: string) => (String(form.get(k) ?? "").trim() || null);
  let id: string;
  try {
    const r = await enterSalesManually(db, ctx, {
      startDate: s("startDate") ?? "",
      endDate: (form.get("period") === "weekly" ? s("endDate") : s("startDate")) ?? "",
      netFood: s("netFood"), netBeverage: s("netBeverage"), netOther: s("netOther"), discounts: s("discounts"),
      refunds: s("refunds"), tax: s("tax"), tips: s("tips"), giftCardSold: s("giftCardSold"), checkCount: s("checkCount"),
    });
    id = r.id;
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
  redirect(`/l/${locationId}/sales/${id}`);
}

export async function approveSalesAction(locationId: string, reportId: string, expectedVersion: number, replace: boolean): Promise<SalesActionResult> {
  try {
    const { ctx, db } = await requireLocationCtx(locationId, "sales:approve");
    await approveSalesReport(db, ctx, reportId, { expectedVersion, replaceOverlapping: replace });
    refresh();
    return { ok: true };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message, details: e.details };
    throw e;
  }
}

export async function rejectSalesAction(locationId: string, reportId: string): Promise<SalesActionResult> {
  try {
    const { ctx, db } = await requireLocationCtx(locationId, "sales:approve");
    await rejectSalesReport(db, ctx, reportId);
    refresh();
    return { ok: true };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}

export async function backfillCheckCountsAction(locationId: string): Promise<SalesActionResult & { filled?: number }> {
  try {
    const { ctx, db } = await requireLocationCtx(locationId, "sales:import");
    const r = await backfillCheckCounts(db, getStorage(), ctx);
    refresh();
    return { ok: true, filled: r.filled };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}

export async function deleteSalesAction(locationId: string, reportId: string): Promise<SalesActionResult> {
  try {
    const { ctx, db } = await requireLocationCtx(locationId, "sales:import");
    await deleteSalesReport(db, getStorage(), ctx, reportId);
    refresh();
    return { ok: true };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}
