"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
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
    if (e instanceof z.ZodError) return "Check the highlighted fields: " + e.issues.map((i) => i.path.join(".")).join(", ");
    throw e;
  }
  redirect(`/l/${locationId}`);
}
