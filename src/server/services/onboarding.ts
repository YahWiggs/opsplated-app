import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db, DbOrTx } from "@/db/client";
import { auditEvents, locations, memberships, organizations } from "@/db/schema";
import { isMorningCutoff } from "@/domain/calendar";
import { HOLIDAYS } from "@/domain/closures";
import { SPEND_CATEGORIES } from "@/domain/costEngine";
import { EMAIL_ALERTS, MAX_ALERT_PEOPLE } from "@/domain/emailAlerts";
import { AppError } from "../errors";
import { recalcPayFromRates } from "./labor";
import { LocationContext, requirePermission } from "../access";
import { checklistLogins } from "./checklistAssignments";
import { getKitchenSettings, upsertKitchenSettings } from "./ops";
import { refreshOpenPrepSheets } from "./prepSheets";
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
  businessDayCutoff: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .refine(isMorningCutoff, "\"Business day ends at\" has to be a morning time, like 4:00 AM. It isn't your closing time."),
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

const time = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), z.literal("").transform(() => null), z.null()]);
const storeHoursSchema = z
  .array(z.object({ open: time, close: time }).nullable())
  .length(7)
  .superRefine((days, c) => {
    if (days.every((d) => d === null)) c.addIssue({ code: "custom", message: "Leave at least one day open." });
    if (days.some((d) => d && ((d.open === null) !== (d.close === null) || (d.open !== null && d.open === d.close)))) c.addIssue({ code: "custom", message: "Enter both an open and a close time, or leave both blank." });
  });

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
  /** These are left as they are when not given. */
  noOvertimeRate: z.boolean().optional(),
  payrollTaxPercent: z.union([z.literal("").transform(() => "0"), z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/)]).optional(),
  storeHours: storeHoursSchema.nullable().optional(),
  closedHolidays: z.array(z.enum(HOLIDAYS.map((h) => h.key) as [string, ...string[]])).optional(),
  closedDates: z.array(z.object({ date: z.iso.date(), name: z.string().trim().max(60) })).max(200).optional(),
  /** The rest need "Run the kitchen". */
  prepCushionPct: z.string().trim().regex(/^(\d{1,2}|100)$/).optional(),
  emailAlerts: z.array(z.enum(EMAIL_ALERTS.map((a) => a.key) as [string, ...string[]])).optional(),
  emailAlertUsers: z.array(z.string().max(100)).max(100).optional(),
});

/** Logins that can get a store's email alerts: the people who run its kitchen. */
export async function alertRecipients(db: DbOrTx, ctx: LocationContext) {
  return (await checklistLogins(db, ctx)).filter((l) => l.runsKitchen).map((l) => ({ userId: l.userId, name: l.name, email: l.email }));
}

export async function updateLocationSettings(db: Db, ctx: LocationContext, raw: unknown) {
  requirePermission(ctx, "settings:manage");
  const parsed = locationSettingsSchema.parse(raw);
  const { prepCushionPct, ...input } = parsed;
  if (input.closedDates) {
    input.closedDates = [...new Map(input.closedDates.map((d) => [d.date, d])).values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  if (input.emailAlerts || input.emailAlertUsers) {
    requirePermission(ctx, "ops:manage");
    const allowed = new Set((await alertRecipients(db, ctx)).map((r) => r.userId));
    // People who have since left the team drop off on their own.
    input.emailAlertUsers = (input.emailAlertUsers ?? []).filter((id) => allowed.has(id));
    if (input.emailAlerts?.length && !input.emailAlertUsers.length) throw new AppError("bad_request", "Pick who gets the email alerts.");
    if (input.emailAlertUsers.length > MAX_ALERT_PEOPLE) throw new AppError("bad_request", `Pick up to ${MAX_ALERT_PEOPLE} people for email alerts.`);
  }
  const cushionBefore = (await getKitchenSettings(db, ctx)).prep.cushionPct;
  const { saved, prepChanged } = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(locations).where(and(eq(locations.id, ctx.locationId), eq(locations.organizationId, ctx.organizationId))).for("update");
    const [loc] = await tx
      .update(locations)
      .set({ ...input, foodTargetPercent: input.foodTargetPercent || null, laborTargetPercent: input.laborTargetPercent || null, updatedAt: new Date() })
      .where(and(eq(locations.id, ctx.locationId), eq(locations.organizationId, ctx.organizationId)))
      .returning();
    if (!loc) throw new AppError("not_found", "Location not found.");
    // Labor already in the app follows the setting, both ways.
    if (loc.noOvertimeRate !== before.noOvertimeRate) await recalcPayFromRates(tx, ctx);
    if (prepCushionPct !== undefined) await upsertKitchenSettings(tx, ctx, { prepCushionPct: Number(prepCushionPct) });
    await tx.insert(auditEvents).values({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      actorUserId: ctx.userId,
      action: "location.settings_updated",
      entityType: "location",
      entityId: loc.id,
      data: parsed,
    });
    const closures = (l: typeof loc) => JSON.stringify([l.storeHours?.map((d) => d !== null) ?? null, l.closedHolidays, l.closedDates.map((d) => d.date)]);
    return { saved: loc, prepChanged: closures(loc) !== closures(before) || (prepCushionPct !== undefined && Number(prepCushionPct) !== cushionBefore) };
  });
  // Closed days and the cushion change what today's and tomorrow's prep sheets call for.
  if (prepChanged) await refreshOpenPrepSheets(db, ctx);
  return saved;
}
