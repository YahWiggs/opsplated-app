"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { isAppError } from "@/server/errors";
import { approveLaborReport, deleteLaborReport, rejectLaborReport } from "@/server/services/labor";
import { addStaff, setStaffActive } from "@/server/services/staff";
import { createTipPool, deleteTipPool, setTipPoolPaid, TipPoolInput } from "@/server/services/tips";
import { requireLocationCtx } from "@/server/session";
import { getStorage } from "@/server/storage";

export type ActionResult = { ok: true; message?: string } | { ok: false; message: string } | null;

async function attempt(fn: () => Promise<unknown>): Promise<ActionResult> {
  try {
    await fn();
    refresh();
    return { ok: true };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}

export async function approveLaborAction(locationId: string, reportId: string, expectedVersion: number, replace: boolean): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  return attempt(() => approveLaborReport(db, ctx, reportId, { expectedVersion, replaceOverlapping: replace }));
}

export async function rejectLaborAction(locationId: string, reportId: string): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  return attempt(() => rejectLaborReport(db, ctx, reportId));
}

export async function addStaffAction(locationId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  const r = await attempt(() => addStaff(db, ctx, { name: String(form.get("name") ?? ""), jobTitle: String(form.get("jobTitle") ?? "") }));
  return r?.ok ? { ok: true, message: "Added." } : r;
}

export async function setStaffActiveAction(locationId: string, staffId: string, active: boolean): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  return attempt(() => setStaffActive(db, ctx, staffId, active));
}

export async function createTipPoolAction(locationId: string, input: TipPoolInput): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  let id: string;
  try {
    id = (await createTipPool(db, ctx, input)).id;
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
  redirect(`/l/${locationId}/tips/${id}`);
}

export async function setTipPoolPaidAction(locationId: string, poolId: string, paid: boolean): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  return attempt(() => setTipPoolPaid(db, ctx, poolId, paid));
}

export async function deleteTipPoolAction(locationId: string, poolId: string): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  const r = await attempt(() => deleteTipPool(db, ctx, poolId));
  if (r?.ok) redirect(`/l/${locationId}/tips`);
  return r;
}

export async function deleteLaborAction(locationId: string, reportId: string): Promise<ActionResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  return attempt(() => deleteLaborReport(db, getStorage(), ctx, reportId));
}
