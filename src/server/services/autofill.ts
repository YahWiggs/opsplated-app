import { and, count, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { employeeRequests, locations, scheduleSettings, scheduleShifts, scheduleWeeks, staffAvailability, type StaffingNeed } from "@/db/schema";
import { autoFill, needsFromWeek, slotLabel, slotsFromNeeds, slotsFromWeek, uncoveredSlots } from "@/domain/autofill";
import { dayOfWeek, startOfWeek } from "@/domain/calendar";
import { D, sum } from "@/domain/money";
import { costByDay, laborPct, sameName, withPayrollTax } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { audit, can, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { closedDays } from "./closures";
import { DATE, locationToday, parse, TIME } from "./ops";
import { getScheduleSettings, getWeek, isPublished, listRoster, schedulable, scheduleWeekData, shiftsBetween, touchWeek } from "./schedule";

/**
 * Auto-fill: what each day needs, and drafting a week from it (or from a past week). Drafts
 * are only written to weeks that aren't posted, so the team never sees one before a manager does.
 */

const MAX_NEEDS = 80;
const MAX_PER_SHIFT = 20;
/** How far back a week can be to start a draft from it. */
const PAST_WEEKS = 12;

export async function getStaffingNeeds(db: DbOrTx, ctx: LocationContext): Promise<StaffingNeed[]> {
  requirePermission(ctx, "ops:manage");
  const [row] = await db.select({ needs: scheduleSettings.staffingNeeds }).from(scheduleSettings).where(eq(scheduleSettings.locationId, ctx.locationId));
  return row?.needs ?? [];
}

export interface StaffingNeedInput {
  position: string;
  start: string;
  end: string;
  breakMinutes: string;
  /** Sunday to Saturday. Blank is none. */
  counts: string[];
}

export async function saveStaffingNeeds(db: DbOrTx, ctx: LocationContext, input: StaffingNeedInput[]) {
  requirePermission(ctx, "ops:manage");
  if (input.length > MAX_NEEDS) throw new AppError("bad_request", `Keep it to ${MAX_NEEDS} rows.`);
  const needs: StaffingNeed[] = input.map((n) => {
    const position = n.position.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!position) throw new AppError("bad_request", "Pick a position for each row.");
    const start = parse(TIME, n.start);
    const end = parse(TIME, n.end);
    if (start === end) throw new AppError("bad_request", `${position}: start and end are the same time.`);
    const breakMinutes = Number(n.breakMinutes || 0);
    if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 240) throw new AppError("bad_request", `${position}: break must be 0 to 240 minutes.`);
    const counts = Array.from({ length: 7 }, (_, d) => Number(n.counts[d]?.trim() || 0));
    if (counts.some((c) => !Number.isInteger(c) || c < 0 || c > MAX_PER_SHIFT)) throw new AppError("bad_request", `${position}: enter how many people as a whole number, up to ${MAX_PER_SHIFT}.`);
    return { position, start, end, breakMinutes, counts };
  });
  await db
    .insert(scheduleSettings)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, staffingNeeds: needs })
    .onConflictDoUpdate({ target: scheduleSettings.locationId, set: { staffingNeeds: needs, updatedAt: new Date() } });
  await audit(db, ctx, "schedule.staffing_needs_saved", "schedule_settings", ctx.locationId, { rows: needs.length });
  return needs.length;
}

export interface PastWeek {
  weekStart: string;
  shifts: number;
}

/** Recent weeks before this one that have shifts, newest first. */
export async function pastWeeks(db: DbOrTx, ctx: LocationContext, before: string): Promise<PastWeek[]> {
  requirePermission(ctx, "ops:manage");
  const { loc } = await locationToday(db, ctx);
  const week = startOfWeek(parse(DATE, before), loc.weekStart);
  const rows = await db
    .select({ date: scheduleShifts.shiftDate, n: count() })
    .from(scheduleShifts)
    .where(and(eq(scheduleShifts.locationId, ctx.locationId), gte(scheduleShifts.shiftDate, addDays(week, -7 * PAST_WEEKS)), lt(scheduleShifts.shiftDate, week)))
    .groupBy(scheduleShifts.shiftDate);
  const out = new Map<string, number>();
  for (const r of rows) {
    const start = startOfWeek(r.date, loc.weekStart);
    out.set(start, (out.get(start) ?? 0) + r.n);
  }
  return [...out].map(([weekStart, shifts]) => ({ weekStart, shifts })).sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1));
}

/** The staffing needs a past week adds up to, for the manager to check and save. */
export async function staffingNeedsFromWeek(db: DbOrTx, ctx: LocationContext, sourceWeek: string): Promise<StaffingNeed[]> {
  requirePermission(ctx, "ops:manage");
  const { loc } = await locationToday(db, ctx);
  const week = startOfWeek(parse(DATE, sourceWeek), loc.weekStart);
  const shifts = await shiftsBetween(db, ctx, week, addDays(week, 6));
  if (!shifts.length) throw new AppError("bad_request", "That week has no shifts to read.");
  const needs = needsFromWeek(shifts, await listRoster(db, ctx, { includeInactive: true }), dayOfWeek);
  if (!needs.length) throw new AppError("bad_request", "The shifts that week have no positions, so there's nothing to count.");
  return needs;
}

export type AutoFillSource = { from: "needs" } | { from: "week"; week: string };

export interface AutoFillReport {
  /** Shifts given to someone. */
  filled: number;
  open: { date: string; label: string; reasons: string[] }[];
  /** Past week only: shifts that went to someone else, and why. */
  changed: { date: string; label: string; name: string; reasons: string[] }[];
  /** Days skipped because the store is closed. */
  closed: { date: string; reason: string }[];
  /** Past week only: open days that had no shifts in that week. */
  emptyDays: string[];
  /** Staffing needs only: people with no position, who can't be placed. */
  noPosition: string[];
  /** Null for logins that can't see labor cost. */
  cost: {
    total: number;
    sales: number | null;
    pct: number | null;
    target: number | null;
    /** Dollars over the target. Zero when it's met, null when it can't be checked. */
    over: number | null;
    /** Shifts whose person has no pay rate, so the cost reads low. */
    missingRates: number;
    /** Open days with no sales or estimate, so the percent can't be checked. */
    daysWithoutSales: string[];
  } | null;
}

/** Hold the week so two auto-fills, or an auto-fill and a post, can't run over each other. */
async function lockDraft(tx: DbOrTx, ctx: LocationContext, weekStart: string) {
  await tx
    .insert(scheduleWeeks)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, weekStart })
    .onConflictDoUpdate({ target: [scheduleWeeks.locationId, scheduleWeeks.weekStart], set: { updatedAt: new Date() } });
  if (isPublished(await getWeek(tx, ctx, weekStart))) throw new AppError("conflict", "This week is already posted. Take it down first, so the team doesn't see a draft.");
}

/**
 * Draft the rest of a week. Shifts already on it stay as they are, apart from open shifts an
 * earlier auto-fill left, which are tried again. Days before today are left alone.
 */
export async function autoFillWeek(db: Db, ctx: LocationContext, weekStart: string, source: AutoFillSource): Promise<AutoFillReport> {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  const { loc, today } = await locationToday(db, ctx);
  if (startOfWeek(weekStart, loc.weekStart) !== weekStart) throw new AppError("bad_request", "That isn't the start of a week.");
  const end = addDays(weekStart, 6);
  if (end < today) throw new AppError("bad_request", "That week is over.");

  const report = await db.transaction(async (tx) => {
    await lockDraft(tx, ctx, weekStart);
    const closed = await closedDays(tx, ctx, weekStart, end);
    const ahead = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).filter((d) => d >= today);
    const dates = ahead.filter((d) => !closed.has(d));
    const roster = await listRoster(tx, ctx);
    if (!roster.length) throw new AppError("bad_request", "Add your employees first, so there's someone to schedule.");

    let slots;
    let emptyDays: string[] = [];
    if (source.from === "needs") {
      const needs = await getStaffingNeeds(tx, ctx);
      if (!needs.some((n) => n.counts.some((c) => c > 0))) throw new AppError("bad_request", "Set how many people each day needs first, on Schedule > Staffing.");
      slots = slotsFromNeeds(needs, dates, dayOfWeek);
    } else {
      const from = startOfWeek(parse(DATE, source.week), loc.weekStart);
      if (from >= weekStart) throw new AppError("bad_request", "Pick a week before this one.");
      const past = await shiftsBetween(tx, ctx, from, addDays(from, 6));
      if (!past.length) throw new AppError("bad_request", "That week has no shifts to start from.");
      const offset = Math.round((Date.parse(weekStart) - Date.parse(from)) / 86_400_000);
      slots = slotsFromWeek(past, offset, dates);
      emptyDays = dates.filter((d) => !past.some((s) => addDays(s.shiftDate, offset) === d));
    }

    await tx
      .delete(scheduleShifts)
      .where(and(eq(scheduleShifts.locationId, ctx.locationId), eq(scheduleShifts.autoFilled, true), sql`${scheduleShifts.employeeName} is null`, inArray(scheduleShifts.shiftDate, ahead)));
    const around = await shiftsBetween(tx, ctx, addDays(weekStart, -1), addDays(end, 1));
    const inWeek = around.filter((s) => s.shiftDate >= weekStart && s.shiftDate <= end);
    const availability = await tx.select().from(staffAvailability).where(eq(staffAvailability.locationId, ctx.locationId));
    const timeOff = await tx
      .select()
      .from(employeeRequests)
      .where(
        and(
          eq(employeeRequests.locationId, ctx.locationId),
          eq(employeeRequests.kind, "time_off"),
          inArray(employeeRequests.status, ["pending", "approved"]),
          lte(employeeRequests.startDate, end),
          gte(sql`coalesce(${employeeRequests.endDate}, ${employeeRequests.startDate})`, weekStart),
        ),
      );
    const settings = await getScheduleSettings(tx, ctx);
    const ok = await schedulable(tx, ctx);

    const result = autoFill(uncoveredSlots(slots, inWeek, roster), {
      staff: roster.map((r) => ({ ...r, noLogin: !ok(r.name) })),
      existing: inWeek,
      nearby: around.filter((s) => s.shiftDate < weekStart || s.shiftDate > end),
      availability,
      timeOff,
      weekdayOf: dayOfWeek,
      overtimeAfter: Number(settings.overtimeAfter),
    });
    if (result.length) {
      await tx.insert(scheduleShifts).values(
        result.map(({ slot, name }) => ({
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          employeeName: name,
          staffMemberId: roster.find((r) => sameName(r.name, name))?.id ?? null,
          position: slot.position,
          shiftDate: slot.date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          breakMinutes: slot.breakMinutes,
          notes: slot.notes,
          autoFilled: true,
          createdBy: ctx.userId,
        })),
      );
      await touchWeek(tx, ctx, weekStart);
    }
    const line = (r: (typeof result)[number]) => ({ date: r.slot.date, label: slotLabel(r.slot), reasons: r.reasons });
    const open = result.filter((r) => !r.name).map(line);
    await audit(tx, ctx, "schedule.auto_filled", "schedule_week", weekStart, { from: source.from, filled: result.length - open.length, open: open.length });
    return {
      filled: result.length - open.length,
      open,
      changed: result.filter((r) => r.name && r.slot.preferred && !sameName(r.name, r.slot.preferred)).map((r) => ({ ...line(r), name: r.name! })),
      closed: ahead.filter((d) => closed.has(d)).map((date) => ({ date, reason: closed.get(date)! })),
      emptyDays,
      noPosition: source.from === "needs" ? roster.filter((r) => !r.jobTitle && !r.jobs.length).map((r) => r.name) : [],
    };
  });
  return { ...report, cost: await draftCost(db, ctx, weekStart) };
}

/** What the whole week costs now against its sales and the labor target. */
async function draftCost(db: DbOrTx, ctx: LocationContext, weekStart: string): Promise<AutoFillReport["cost"]> {
  if (!can(ctx, "labor:read")) return null;
  const week = await scheduleWeekData(db, ctx, weekStart);
  const [loc] = await db.select({ target: locations.laborTargetPercent }).from(locations).where(eq(locations.id, ctx.locationId));
  const { settings } = week;
  const days = [...costByDay(week.shifts, withPayrollTax(week.roster, settings.payrollTaxPercent), settings.overtimeAfter, settings.overtimeRate).values()];
  const total = sum(days.map((d) => d.cost));
  const byDay = week.forecast.map((f) => ({ date: f.date, sales: f.actual !== null ? D(f.actual) : f.forecast }));
  const daysWithoutSales = byDay.filter((d) => d.sales === null).map((d) => d.date);
  // Without sales for every day, the percent would read too high.
  const sales = daysWithoutSales.length ? null : sum(byDay.map((d) => d.sales!));
  const pct = laborPct(total, sales);
  const targetPct = settings.laborTargetPct ?? loc?.target ?? null;
  const over = pct === null || targetPct === null ? null : total.minus(sales!.times(targetPct).div(100));
  return {
    total: Number(total.toFixed(2)),
    sales: sales === null ? null : Number(sales.toFixed(2)),
    pct: pct === null ? null : Number(pct.toFixed(1)),
    target: targetPct === null ? null : Number(targetPct),
    over: over === null ? null : Number((over.gt(0) ? over : D(0)).toFixed(2)),
    missingRates: days.reduce((t, d) => t + d.missing, 0),
    daysWithoutSales,
  };
}

/** Take back what auto-fill added, keeping anything a manager has entered or changed since. */
export async function undoAutoFill(db: Db, ctx: LocationContext, weekStart: string) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  return db.transaction(async (tx) => {
    await lockDraft(tx, ctx, weekStart);
    const rows = await tx
      .delete(scheduleShifts)
      .where(and(eq(scheduleShifts.locationId, ctx.locationId), eq(scheduleShifts.autoFilled, true), gte(scheduleShifts.shiftDate, weekStart), lte(scheduleShifts.shiftDate, addDays(weekStart, 6))))
      .returning({ id: scheduleShifts.id });
    if (!rows.length) throw new AppError("bad_request", "There are no auto-filled shifts to remove.");
    await touchWeek(tx, ctx, weekStart);
    await audit(tx, ctx, "schedule.auto_fill_undone", "schedule_week", weekStart, { shifts: rows.length });
    return rows.length;
  });
}
