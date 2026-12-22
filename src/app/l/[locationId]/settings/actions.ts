"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { isAppError } from "@/server/errors";
import { updateLocationSettings } from "@/server/services/onboarding";
import { requireLocationCtx } from "@/server/session";

export async function saveSettingsAction(locationId: string, _prev: string | null, form: FormData): Promise<string | null> {
  const { ctx, db } = await requireLocationCtx(locationId, "settings:manage");
  try {
    await updateLocationSettings(db, ctx, {
      name: form.get("name"),
      timezone: form.get("timezone"),
      weekStart: form.get("weekStart"),
      businessDayCutoff: form.get("businessDayCutoff"),
      foodTargetPercent: form.get("foodTargetPercent") ?? "",
      laborTargetPercent: form.get("laborTargetPercent") ?? "",
      cogsCategories: form.getAll("cogsCategories"),
      feeAllocation: form.get("feeAllocation"),
      reconcileTolerance: form.get("reconcileTolerance"),
      noOvertimeRate: form.has("noOvertimeRate"),
    });
  } catch (e) {
    if (e instanceof z.ZodError) return "Check: " + e.issues.map((i) => i.path.join(".")).join(", ");
    if (isAppError(e)) return e.message;
    throw e;
  }
  refresh();
  return "Saved.";
}
