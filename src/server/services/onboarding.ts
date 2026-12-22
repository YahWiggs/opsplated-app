import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { auditEvents, locations, memberships, organizations } from "@/db/schema";
import { SPEND_CATEGORIES } from "@/domain/costEngine";
import { AppError } from "../errors";
import { recalcPayFromRates } from "./labor";
import { LocationContext, requirePermission } from "../access";
import { ensureStandardVendors } from "./vendors";

export const onboardingSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  locationName: z.string().trim().min(2).max(120),
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown time zone"),
  weekStart: z.coerce.number().int().min(0).max(6),
  businessDayCutoff: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  foodTargetPercent: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/).optional().or(z.literal("")),
  includeBeverageInCogs: z.boolean().default(false),
});

export async function createOrganizationWithLocation(db: Db, userId: string, raw: unknown) {
  const input = onboardingSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values({ name: input.organizationName }).returning();
    const [loc] = await tx
      .insert(locations)
      .values({
        organizationId: org.id,
        name: input.locationName,
        timezone: input.timezone,
        weekStart: input.weekStart,
        businessDayCutoff: input.businessDayCutoff,
        foodTargetPercent: input.foodTargetPercent || null,
        cogsCategories: input.includeBeverageInCogs ? ["food", "beverage"] : ["food"],
      })
      .returning();
    await tx.insert(memberships).values({ userId, organizationId: org.id, locationId: null, role: "owner" });
    await ensureStandardVendors(tx, org.id);
    await tx.insert(auditEvents).values({
      organizationId: org.id,
      locationId: loc.id,
      actorUserId: userId,
      action: "organization.created",
      entityType: "organization",
      entityId: org.id,
    });
    return { organization: org, location: loc };
  });
}

export const locationSettingsSchema = z.object({
  name: z.string().trim().min(2).max(120),
  timezone: onboardingSchema.shape.timezone,
  weekStart: onboardingSchema.shape.weekStart,
  businessDayCutoff: onboardingSchema.shape.businessDayCutoff,
  foodTargetPercent: onboardingSchema.shape.foodTargetPercent,
  laborTargetPercent: onboardingSchema.shape.foodTargetPercent,
  cogsCategories: z.array(z.enum(SPEND_CATEGORIES)).min(1),
  feeAllocation: z.enum(["separate", "proportional"]),
  reconcileTolerance: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
  /** Left as it is when not given. */
  noOvertimeRate: z.boolean().optional(),
});

export async function updateLocationSettings(db: Db, ctx: LocationContext, raw: unknown) {
  requirePermission(ctx, "settings:manage");
  const input = locationSettingsSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [before] = await tx.select({ noOvertimeRate: locations.noOvertimeRate }).from(locations).where(and(eq(locations.id, ctx.locationId), eq(locations.organizationId, ctx.organizationId))).for("update");
    const [loc] = await tx
      .update(locations)
      .set({ ...input, foodTargetPercent: input.foodTargetPercent || null, laborTargetPercent: input.laborTargetPercent || null, updatedAt: new Date() })
      .where(and(eq(locations.id, ctx.locationId), eq(locations.organizationId, ctx.organizationId)))
      .returning();
    if (!loc) throw new AppError("not_found", "Location not found.");
    // Labor already in the app follows the setting, both ways.
    if (loc.noOvertimeRate !== before.noOvertimeRate) await recalcPayFromRates(tx, ctx);
    await tx.insert(auditEvents).values({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      actorUserId: ctx.userId,
      action: "location.settings_updated",
      entityType: "location",
      entityId: loc.id,
      data: input,
    });
    return loc;
  });
}
