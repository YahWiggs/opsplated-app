"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { resolveLocationAccess } from "@/server/access";
import { applyTemplate } from "@/server/services/franchiseTemplates";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { requireUser } from "@/server/session";

export async function createOrganizationAction(_prev: string | null, form: FormData): Promise<string | null> {
  const user = await requireUser();
  let locationId: string;
  try {
    const { location } = await createOrganizationWithLocation(getDb(), user.id, {
      organizationName: form.get("organizationName"),
      locationName: form.get("locationName"),
      timezone: form.get("timezone"),
      weekStart: form.get("weekStart"),
      businessDayCutoff: form.get("businessDayCutoff"),
      foodTargetPercent: form.get("foodTargetPercent") ?? "",
      includeBeverageInCogs: form.get("includeBeverageInCogs") === "on",
    });
    locationId = location.id;
  } catch (e) {
    if (e instanceof z.ZodError && e.issues[0].path[0] === "businessDayCutoff" && e.issues[0].code === "custom") return e.issues[0].message;
    if (e instanceof z.ZodError) return "Check the highlighted fields: " + e.issues.map((i) => i.path.join(".")).join(", ");
    throw e;
  }
  const franchiseSet = String(form.get("franchiseSet") ?? "");
  if (franchiseSet) {
    // The location exists either way; if the copy fails the owner can add the set later from Recipes.
    try {
      await applyTemplate(getDb(), await resolveLocationAccess(getDb(), user.id, locationId), franchiseSet);
    } catch (e) {
      console.error("franchise set apply failed", e);
    }
  }
  // With billing on, a new account has no plan yet, so this leads to the Billing page to start the trial.
  redirect(`/l/${locationId}`);
}
