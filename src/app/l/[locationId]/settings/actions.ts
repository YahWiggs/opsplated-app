"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { isAppError } from "@/server/errors";
import { updateLocationSettings } from "@/server/services/onboarding";
import { requireLocationCtx } from "@/server/session";

const LABELS: Record<string, string> = {
  payrollTaxPercent: "payroll tax % (0 to 99.99)",
  prepCushionPct: "prep cushion % (a whole number from 0 to 100)",
  storeHours: "store hours",
  closedDates: "other closed days (each needs a date)",
};

/** Hours and closed days travel as one JSON field. */
function parseClosures(raw: FormDataEntryValue | null) {
  if (typeof raw !== "string") return {};
  try {
    const { storeHours, closedHolidays, closedDates } = JSON.parse(raw);
    return { storeHours, closedHolidays, closedDates };
  } catch {
    return {};
  }
}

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
      payrollTaxPercent: form.get("payrollTaxPercent") ?? "",
      ...parseClosures(form.get("closures")),
      // Only on the form for people who run the kitchen.
      ...(form.has("prepCushionPct") && { prepCushionPct: form.get("prepCushionPct") }),
      ...(form.has("emailAlertsShown") && { emailAlerts: form.getAll("emailAlerts"), emailAlertUsers: form.getAll("emailAlertUsers") }),
    });
  } catch (e) {
    if (e instanceof z.ZodError) return e.issues[0].code === "custom" ? e.issues[0].message : "Check: " + [...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? i.path.join(".")))].join(", ");
    if (isAppError(e)) return e.message;
    throw e;
  }
  refresh();
  return "Saved.";
}
