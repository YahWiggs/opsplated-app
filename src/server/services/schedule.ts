import { and, asc, between, eq, gte, isNull, lte, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "@/db/client";
import {
  DAY_NOTE_KINDS,
  employeeRequests,
  locations,
  memberships,
  scheduleDayNotes,
  scheduleSettings,
  scheduleShifts,
  scheduleWeeks,
  staffAvailability,
  staffMembers,
  type SchedulePosition,
  type SalaryPeriod,
  type ShiftPreset,
  type StaffJob,
} from "@/db/schema";
import { startOfWeek } from "@/domain/calendar";
import { parseAmount } from "@/domain/money";
import { DEFAULT_POSITIONS, DEFAULT_PRESETS, overtimeRateFor, sameName, weeklySalary } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { audit, can, canAny, LocationContext, requireAnyPermission, requirePermission } from "../access";
import { AppError } from "../errors";
import { salesForecast } from "./kitchen";
import { recalcPayFromRates } from "./labor";
import { DATE, locationToday, optText, owned, parse, rosterId, TIME } from "./ops";

/**
 * The schedule: shifts (including open shifts), posting a week for the team, notes on days,
 * the staff roster with pay and limits, and schedule setup. Writing the schedule needs
 * ops:manage; seeing it needs kitchen:schedule. Pay is only returned with labor:read.
 */

export const canSeeSchedule = (ctx: LocationContext) => canAny(ctx, "kitchen:schedule", "ops:manage");
export const canWriteSchedule = (ctx: LocationContext) => can(ctx, "ops:manage");

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getScheduleSettings(db: DbOrTx, ctx: LocationContext) {
  const [row] = await db.select().from(scheduleSettings).where(eq(scheduleSettings.locationId, ctx.locationId));
  const [loc] = await db.select({ noOvertimeRate: locations.noOvertimeRate, payrollTaxPercent: locations.payrollTaxPercent }).from(locations).where(eq(locations.id, ctx.locationId));
  return {
    positions: (row?.positions?.length ? row.positions : DEFAULT_POSITIONS) as SchedulePosition[],
    presets: (row?.presets?.length ? row.presets : DEFAULT_PRESETS) as ShiftPreset[],
    laborTargetPct: row?.laborTargetPct ?? null,
    overtimeAfter: row?.overtimeAfter ?? "40",
    /** 1.5, or 1 when the store settings say "No overtime rate". */
    overtimeRate: overtimeRateFor(loc?.noOvertimeRate ?? false),
    /** Employer payroll taxes to add on top of wages, from the store settings. */
    payrollTaxPercent: loc?.payrollTaxPercent ?? "0",
    dayStart: row?.dayStart ?? "06:00",
    dayEnd: row?.dayEnd ?? "23:00",
    /** Whether a manager approves shift swaps and open-shift pick-ups. */
    swapNeedsApproval: row?.swapNeedsApproval ?? true,
    /** Whether shifts only go to employees matched to a team login. */
    requireLogin: row?.requireLogin ?? false,
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

export async function saveScheduleSettings(
  db: DbOrTx,
  ctx: LocationContext,
  input: { positions: SchedulePosition[]; presets: { label: string; start: string; end: string; breakMinutes: string | number; position: string }[]; laborTargetPct: string; overtimeAfter: string; dayStart: string; dayEnd: string; swapNeedsApproval?: boolean; requireLogin?: boolean },
) {
  requirePermission(ctx, "ops:manage");
  const positions = input.positions
    .map((p) => ({ name: p.name.replace(/\s+/g, " ").trim().slice(0, 40), color: HEX.test(p.color) ? p.color : "#5b7083" }))
    .filter((p) => p.name);
  if (new Set(positions.map((p) => p.name.toLowerCase())).size !== positions.length) throw new AppError("bad_request", "Two positions have the same name.");
  const presets: ShiftPreset[] = input.presets
    .filter((p) => p.label.trim() || p.start || p.end)
    .map((p) => {
      const label = p.label.trim().slice(0, 20);
      if (!label) throw new AppError("bad_request", "Name each quick shift.");
      parse(TIME, p.start);
      parse(TIME, p.end);
      const breakMinutes = Number(p.breakMinutes || 0);
      if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 240) throw new AppError("bad_request", `Break for ${label} must be 0 to 240 minutes.`);
      return { label, start: p.start, end: p.end, breakMinutes, position: p.position.trim() || null };
    });
  const pct = input.laborTargetPct.trim() ? parseAmount(input.laborTargetPct) : null;
  if (input.laborTargetPct.trim() && (!pct || pct.lte(0) || pct.gte(100))) throw new AppError("bad_request", "Labor target must be a percent between 0 and 100.");
  const ot = parseAmount(input.overtimeAfter || "40");
  if (!ot || ot.lte(0) || ot.gt(80)) throw new AppError("bad_request", "Overtime must start between 1 and 80 hours.");
  const values = {
    positions,
    presets,
    laborTargetPct: pct?.toString() ?? null,
    overtimeAfter: ot.toString(),
    dayStart: parse(TIME, input.dayStart),
    dayEnd: parse(TIME, input.dayEnd),
    ...(input.swapNeedsApproval === undefined ? {} : { swapNeedsApproval: input.swapNeedsApproval }),
    ...(input.requireLogin === undefined ? {} : { requireLogin: input.requireLogin }),
  };
  await db
    .insert(scheduleSettings)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, ...values })
    .onConflictDoUpdate({ target: scheduleSettings.locationId, set: { ...values, updatedAt: new Date() } });
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

export type RosterEntry = typeof staffMembers.$inferSelect & {
  /** Their salary as a weekly amount. Null for hourly staff, and for logins that can't see pay. */
  weeklySalary: string | null;
};

/** Staff for scheduling. Pay is blanked unless the login can see labor cost. */
export async function listRoster(db: DbOrTx, ctx: LocationContext, opts: { includeInactive?: boolean } = {}): Promise<RosterEntry[]> {
  requireAnyPermission(ctx, "kitchen:schedule", "ops:manage", "labor:read");
  const where = [eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)];
  if (!opts.includeInactive) where.push(eq(staffMembers.active, true));
  const rows = await db.select().from(staffMembers).where(and(...where)).orderBy(asc(sql`lower(${staffMembers.name})`));
  const pay = can(ctx, "labor:read");
  const manage = can(ctx, "ops:manage");
  return rows.map((r) => ({
    ...r,
    hourlyRate: pay ? r.hourlyRate : null,
    salaryAmount: pay ? r.salaryAmount : null,
    weeklySalary: pay ? weeklySalary(r.salaryAmount, r.salaryPeriod)?.toString() ?? null : null,
    jobs: (r.jobs ?? []).map((j) => ({ position: j.position, rate: pay ? j.rate : null })),
    phone: manage ? r.phone : null,
    email: manage ? r.email : null,
    notes: manage ? r.notes : null,
  }));
}

const hoursField = (v: unknown, label: string) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const d = parseAmount(v);
  if (!d || d.lt(0) || d.gt(100)) throw new AppError("bad_request", `${label} must be 0 to 100 hours.`);
  return d.toString();
};

const rateField = (v: unknown, label: string) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const d = parseAmount(v);
  if (!d || d.lt(0) || d.gt(500)) throw new AppError("bad_request", `${label} must be a dollar amount.`);
  return d.toString();
};

const salaryField = (v: unknown) => {
  const d = parseAmount(v);
  if (!d || d.lte(0) || d.gt(1_000_000)) throw new AppError("bad_request", "Enter their salary as a dollar amount.");
  return d.toString();
};

export interface StaffProfileInput {
  name: string;
  jobTitle: string;
  phone: string;
  email: string;
  hireDate: string;
  minHoursWeek: string;
  maxHoursWeek: string;
  maxDaysWeek: string;
  notes: string;
  /** Left out: pay type stays as it is. */
  payType?: string;
  salaryAmount?: string;
  salaryPeriod?: string;
  hourlyRate?: string;
  jobs?: { position: string; rate: string }[];
}

/**
 * Add or edit someone on the roster. Contact, limits and positions need ops:manage; pay rates
 * need labor:manage and are left alone otherwise. Changed pay reworks the labor files that use
 * it. A rename carries over to their shifts, availability and requests.
 */
export async function saveStaffProfile(db: DbOrTx, ctx: LocationContext, id: string | null, input: StaffProfileInput) {
  return db.transaction((tx) => saveProfile(tx, ctx, id, input));
}

async function saveProfile(db: DbOrTx, ctx: LocationContext, id: string | null, input: StaffProfileInput) {
  requirePermission(ctx, "ops:manage");
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 80) throw new AppError("bad_request", "Enter a name between 2 and 80 characters.");
  const v = parse(
    z.object({ jobTitle: optText(60), phone: optText(30), email: optText(120), notes: optText(1000), hireDate: z.preprocess((x) => (x === "" ? null : x), DATE.nullable()) }),
    { jobTitle: input.jobTitle, phone: input.phone, email: input.email, notes: input.notes, hireDate: input.hireDate },
  );
  if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) throw new AppError("bad_request", "That email doesn't look right.");
  const maxDays = input.maxDaysWeek.trim() ? Number(input.maxDaysWeek) : null;
  if (maxDays !== null && (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 7)) throw new AppError("bad_request", "Max days must be 1 to 7.");
  const minH = hoursField(input.minHoursWeek, "Min hours");
  const maxH = hoursField(input.maxHoursWeek, "Max hours");
  if (minH && maxH && Number(minH) > Number(maxH)) throw new AppError("bad_request", "Min hours is more than max hours.");
  const values: Partial<typeof staffMembers.$inferInsert> = { name, ...v, minHoursWeek: minH, maxHoursWeek: maxH, maxDaysWeek: maxDays, updatedAt: new Date() };
  const payAllowed = can(ctx, "labor:manage");
  const salaried = input.payType === "salary";
  if (payAllowed && input.payType !== undefined) {
    const period: SalaryPeriod = input.salaryPeriod === "week" ? "week" : "year";
    Object.assign(values, salaried ? { salaryAmount: salaryField(input.salaryAmount), salaryPeriod: period } : { salaryAmount: null });
  }
  const seen = new Set<string>();
  const jobs: StaffJob[] = (input.jobs ?? [])
    .map((j) => ({ position: j.position.replace(/\s+/g, " ").trim().slice(0, 40), rate: payAllowed ? rateField(j.rate, `Rate for ${j.position}`) : null }))
    .filter((j) => j.position && !seen.has(j.position.toLowerCase()) && seen.add(j.position.toLowerCase()));

  const [clash] = await db
    .select({ id: staffMembers.id })
    .from(staffMembers)
    .where(and(eq(staffMembers.locationId, ctx.locationId), sql`lower(${staffMembers.name}) = lower(${name})`));
  if (clash && clash.id !== id) throw new AppError("duplicate", `${name} is already on the roster.`);

  if (!id) {
    const [row] = await db
      .insert(staffMembers)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        ...values,
        name,
        jobs,
        hourlyRate: payAllowed ? rateField(input.hourlyRate, "Pay rate") : null,
      })
      .returning({ id: staffMembers.id });
    await audit(db, ctx, "staff.added", "staff_member", row.id, { name });
    // Link shifts and availability already entered under this name.
    await db.update(scheduleShifts).set({ staffMemberId: row.id }).where(and(eq(scheduleShifts.locationId, ctx.locationId), sql`lower(${scheduleShifts.employeeName}) = lower(${name})`));
    await db.update(staffAvailability).set({ staffMemberId: row.id }).where(and(eq(staffAvailability.locationId, ctx.locationId), sql`lower(${staffAvailability.employeeName}) = lower(${name})`));
    if (payAllowed) await recalcPayFromRates(db, ctx);
    return row.id;
  }

  const prev = await owned(db, staffMembers, id, ctx, "Staff member");
  if (payAllowed) {
    // The form hides the hourly rate for salaried staff, so keep it for if they go back to hourly.
    if (!salaried) values.hourlyRate = rateField(input.hourlyRate, "Pay rate");
    values.jobs = jobs;
  } else {
    // Keep rates they can't see; only the list of positions changes.
    const old = new Map((prev.jobs ?? []).map((j) => [j.position.toLowerCase(), j.rate]));
    values.jobs = jobs.map((j) => ({ position: j.position, rate: old.get(j.position.toLowerCase()) ?? null }));
  }
  const [saved] = await db.update(staffMembers).set(values).where(eq(staffMembers.id, id)).returning();
  if (prev.name !== name) {
    const was = prev.name;
    await db.update(scheduleShifts).set({ employeeName: name, staffMemberId: id }).where(and(eq(scheduleShifts.locationId, ctx.locationId), sql`lower(${scheduleShifts.employeeName}) = lower(${was})`));
    await db.update(staffAvailability).set({ employeeName: name, staffMemberId: id }).where(and(eq(staffAvailability.locationId, ctx.locationId), sql`lower(${staffAvailability.employeeName}) = lower(${was})`));
    await db.update(employeeRequests).set({ employeeName: name }).where(and(eq(employeeRequests.locationId, ctx.locationId), sql`lower(${employeeRequests.employeeName}) = lower(${was})`));
    await db.update(employeeRequests).set({ coverName: name }).where(and(eq(employeeRequests.locationId, ctx.locationId), sql`lower(${employeeRequests.coverName}) = lower(${was})`));
  }
  if (saved.hourlyRate !== prev.hourlyRate || saved.salaryAmount !== prev.salaryAmount || saved.salaryPeriod !== prev.salaryPeriod) await recalcPayFromRates(db, ctx);
  await audit(db, ctx, "staff.updated", "staff_member", id, { name });
  return id;
}

export async function setRosterActive(db: DbOrTx, ctx: LocationContext, id: string, active: boolean) {
  requirePermission(ctx, "ops:manage");
  await owned(db, staffMembers, id, ctx, "Staff member");
  await db.update(staffMembers).set({ active, updatedAt: new Date() }).where(eq(staffMembers.id, id));
}

// ---------------------------------------------------------------------------
// Only scheduling people with a login
// ---------------------------------------------------------------------------

/** Active employees matched to a login that can still open this location, by roster name. */
export async function linkedNames(db: DbOrTx, ctx: LocationContext): Promise<string[]> {
  const rows = await db
    .selectDistinct({ name: staffMembers.name })
    .from(staffMembers)
    .innerJoin(memberships, and(eq(memberships.userId, staffMembers.userId), eq(memberships.organizationId, ctx.organizationId), or(eq(memberships.locationId, ctx.locationId), isNull(memberships.locationId))))
    .where(and(eq(staffMembers.locationId, ctx.locationId), eq(staffMembers.active, true)));
  return rows.map((r) => r.name);
}

/** Tells whether a name can be given a shift. Always yes unless the store only schedules people with a login. */
export async function schedulable(db: DbOrTx, ctx: LocationContext): Promise<(name: string | null) => boolean> {
  if (!(await getScheduleSettings(db, ctx)).requireLogin) return () => true;
  const linked = await linkedNames(db, ctx);
  return (name) => !name || linked.some((n) => sameName(n, name));
}

export async function requireSchedulable(db: DbOrTx, ctx: LocationContext, ...names: (string | null)[]) {
  const ok = await schedulable(db, ctx);
  const blocked = names.find((n) => !ok(n));
  if (blocked) throw new AppError("invalid_state", `${blocked} isn't linked to a team login, so they can't be scheduled. ${canWriteSchedule(ctx) ? "Link them" : "A manager can link them"} on Schedule > Employees.`);
}

// ---------------------------------------------------------------------------
// Weeks and shifts
// ---------------------------------------------------------------------------

/** Mark the week as changed, so the board shows it differs from what was posted. */
export async function touchWeek(db: DbOrTx, ctx: LocationContext, date: string) {
  const { loc } = await locationToday(db, ctx);
  const weekStart = startOfWeek(date, loc.weekStart);
  await db
    .insert(scheduleWeeks)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, weekStart, changedAt: new Date() })
    .onConflictDoUpdate({ target: [scheduleWeeks.locationId, scheduleWeeks.weekStart], set: { changedAt: new Date(), updatedAt: new Date() } });
}

export async function getWeek(db: DbOrTx, ctx: LocationContext, weekStart: string) {
  const [row] = await db.select().from(scheduleWeeks).where(and(eq(scheduleWeeks.locationId, ctx.locationId), eq(scheduleWeeks.weekStart, weekStart)));
  return row ?? null;
}

export function isPublished(week: { publishedAt: Date | null } | null) {
  return !!week?.publishedAt;
}

/** True when shifts changed after the week was posted, so the team should be told again. */
export function changedSincePublish(week: { publishedAt: Date | null; changedAt: Date | null } | null) {
  return !!week?.publishedAt && !!week.changedAt && week.changedAt > week.publishedAt;
}

export async function publishWeek(db: DbOrTx, ctx: LocationContext, weekStart: string, publish: boolean) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  const now = new Date();
  await db
    .insert(scheduleWeeks)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, weekStart, publishedAt: publish ? now : null, publishedBy: publish ? ctx.userId : null })
    .onConflictDoUpdate({
      target: [scheduleWeeks.locationId, scheduleWeeks.weekStart],
      set: { publishedAt: publish ? now : null, publishedBy: publish ? ctx.userId : null, updatedAt: now },
    });
  // Posting accepts the draft, so "Undo auto-fill" no longer applies to these shifts.
  if (publish) await db.update(scheduleShifts).set({ autoFilled: false }).where(and(eq(scheduleShifts.locationId, ctx.locationId), eq(scheduleShifts.autoFilled, true), gte(scheduleShifts.shiftDate, weekStart), lte(scheduleShifts.shiftDate, addDays(weekStart, 6))));
  await audit(db, ctx, publish ? "schedule.published" : "schedule.unpublished", "schedule_week", weekStart);
}

export async function saveWeekNote(db: DbOrTx, ctx: LocationContext, weekStart: string, note: string) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  const clean = note.trim().slice(0, 500) || null;
  await db
    .insert(scheduleWeeks)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, weekStart, note: clean })
    .onConflictDoUpdate({ target: [scheduleWeeks.locationId, scheduleWeeks.weekStart], set: { note: clean, updatedAt: new Date() } });
}

export async function shiftsBetween(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(scheduleShifts)
    .where(and(eq(scheduleShifts.locationId, ctx.locationId), gte(scheduleShifts.shiftDate, from), lte(scheduleShifts.shiftDate, to)))
    .orderBy(asc(scheduleShifts.shiftDate), asc(scheduleShifts.startTime), asc(scheduleShifts.employeeName));
}

const shiftSchema = z.object({
  employeeName: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(80).nullable()),
  position: optText(40),
  shiftDate: DATE,
  startTime: TIME,
  endTime: TIME,
  breakMinutes: z.coerce.number().int().min(0, "Break can't be negative").max(240, "Break is at most 240 minutes"),
  notes: optText(300),
});

/** Add or edit a shift. A blank name makes it an open shift. */
export async function saveScheduleShift(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "ops:manage");
  const v = parse(shiftSchema, input);
  if (v.startTime === v.endTime) throw new AppError("bad_request", "Start and end are the same time.");
  const staffMemberId = v.employeeName ? await rosterId(db, ctx, v.employeeName) : null;
  let shiftId = id;
  if (id) {
    const prev = await owned(db, scheduleShifts, id, ctx, "Shift");
    // Someone already on a shift can stay on it.
    if (!sameName(prev.employeeName, v.employeeName)) await requireSchedulable(db, ctx, v.employeeName);
    await db.update(scheduleShifts).set({ ...v, staffMemberId, autoFilled: false, updatedAt: new Date() }).where(eq(scheduleShifts.id, id));
    if (prev.shiftDate !== v.shiftDate) await touchWeek(db, ctx, prev.shiftDate);
  } else {
    await requireSchedulable(db, ctx, v.employeeName);
    const [row] = await db
      .insert(scheduleShifts)
      .values({ ...v, staffMemberId, organizationId: ctx.organizationId, locationId: ctx.locationId, createdBy: ctx.userId })
      .returning({ id: scheduleShifts.id });
    shiftId = row.id;
  }
  await touchWeek(db, ctx, v.shiftDate);
  return shiftId!;
}

/** Drag-and-drop: move a shift to another person (or open) and/or day, keeping its times. */
export async function moveScheduleShift(db: DbOrTx, ctx: LocationContext, id: string, to: { employeeName: string | null; shiftDate: string }, copy = false) {
  requirePermission(ctx, "ops:manage");
  const s = await owned(db, scheduleShifts, id, ctx, "Shift");
  const shiftDate = parse(DATE, to.shiftDate);
  const employeeName = to.employeeName?.trim() || null;
  if (copy || !sameName(s.employeeName, employeeName)) await requireSchedulable(db, ctx, employeeName);
  const staffMemberId = employeeName ? await rosterId(db, ctx, employeeName) : null;
  if (copy) {
    await db.insert(scheduleShifts).values({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      employeeName,
      staffMemberId,
      position: s.position,
      shiftDate,
      startTime: s.startTime,
      endTime: s.endTime,
      breakMinutes: s.breakMinutes,
      notes: s.notes,
      createdBy: ctx.userId,
    });
  } else {
    await db.update(scheduleShifts).set({ employeeName, staffMemberId, shiftDate, autoFilled: false, updatedAt: new Date() }).where(eq(scheduleShifts.id, id));
    await touchWeek(db, ctx, s.shiftDate);
  }
  await touchWeek(db, ctx, shiftDate);
}

export async function deleteScheduleShift(db: DbOrTx, ctx: LocationContext, id: string) {
  requirePermission(ctx, "ops:manage");
  const s = await owned(db, scheduleShifts, id, ctx, "Shift");
  await db.delete(scheduleShifts).where(eq(scheduleShifts.id, id));
  await touchWeek(db, ctx, s.shiftDate);
}

/**
 * Copy last week's shifts into this week. Refuses when this week already has shifts. Shifts of people
 * who can't be scheduled without a login come over as open shifts, and their names are returned.
 */
export async function copyWeek(db: DbOrTx, ctx: LocationContext, weekStart: string, fromWeek = addDays(weekStart, -7)) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  parse(DATE, fromWeek);
  const existing = await shiftsBetween(db, ctx, weekStart, addDays(weekStart, 6));
  if (existing.length > 0) throw new AppError("conflict", "This week already has shifts. Clear it first or add shifts one by one.");
  const prev = await shiftsBetween(db, ctx, fromWeek, addDays(fromWeek, 6));
  if (prev.length === 0) throw new AppError("bad_request", "That week has no shifts to copy.");
  const offset = Math.round((Date.parse(weekStart) - Date.parse(fromWeek)) / 86_400_000);
  const ok = await schedulable(db, ctx);
  await db.insert(scheduleShifts).values(
    prev.map((s) => ({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      employeeName: ok(s.employeeName) ? s.employeeName : null,
      staffMemberId: ok(s.employeeName) ? s.staffMemberId : null,
      position: s.position,
      shiftDate: addDays(s.shiftDate, offset),
      startTime: s.startTime,
      endTime: s.endTime,
      breakMinutes: s.breakMinutes,
      notes: s.notes,
      createdBy: ctx.userId,
    })),
  );
  await touchWeek(db, ctx, weekStart);
  return { shifts: prev.length, noLogin: [...new Set(prev.flatMap((s) => (ok(s.employeeName) ? [] : [s.employeeName!])))] };
}

export async function clearWeek(db: DbOrTx, ctx: LocationContext, weekStart: string) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, weekStart);
  const rows = await db
    .delete(scheduleShifts)
    .where(and(eq(scheduleShifts.locationId, ctx.locationId), gte(scheduleShifts.shiftDate, weekStart), lte(scheduleShifts.shiftDate, addDays(weekStart, 6))))
    .returning({ id: scheduleShifts.id });
  await touchWeek(db, ctx, weekStart);
  await audit(db, ctx, "schedule.cleared", "schedule_week", weekStart, { shifts: rows.length });
  return rows.length;
}

// ---------------------------------------------------------------------------
// Day notes
// ---------------------------------------------------------------------------

export async function dayNotesBetween(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(scheduleDayNotes)
    .where(and(eq(scheduleDayNotes.locationId, ctx.locationId), gte(scheduleDayNotes.noteDate, from), lte(scheduleDayNotes.noteDate, to)))
    .orderBy(asc(scheduleDayNotes.noteDate), asc(sql`coalesce(${scheduleDayNotes.atTime}, '')`), asc(scheduleDayNotes.createdAt));
}

export async function saveDayNote(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      noteDate: DATE,
      kind: z.enum(DAY_NOTE_KINDS),
      title: z.string().trim().min(1, "Give the note a title").max(120),
      details: optText(1000),
      atTime: z.preprocess((x) => (x === "" || x === undefined ? null : x), TIME.nullable()),
      headcount: z.preprocess((x) => (x === "" || x === undefined || x === null ? null : Number(x)), z.number().int().min(0).max(100000).nullable()),
    }),
    input,
  );
  if (id) {
    await owned(db, scheduleDayNotes, id, ctx, "Note");
    await db.update(scheduleDayNotes).set({ ...v, updatedAt: new Date() }).where(eq(scheduleDayNotes.id, id));
    return id;
  }
  const [row] = await db
    .insert(scheduleDayNotes)
    .values({ ...v, organizationId: ctx.organizationId, locationId: ctx.locationId, createdBy: ctx.userId })
    .returning({ id: scheduleDayNotes.id });
  return row.id;
}

export async function deleteDayNote(db: DbOrTx, ctx: LocationContext, id: string) {
  requirePermission(ctx, "ops:manage");
  await owned(db, scheduleDayNotes, id, ctx, "Note");
  await db.delete(scheduleDayNotes).where(eq(scheduleDayNotes.id, id));
}

/** Blackout days between two dates, so time off can't be asked for on them. */
export async function blackoutsBetween(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(scheduleDayNotes)
    .where(and(eq(scheduleDayNotes.locationId, ctx.locationId), eq(scheduleDayNotes.kind, "blackout"), gte(scheduleDayNotes.noteDate, from), lte(scheduleDayNotes.noteDate, to)));
}

// ---------------------------------------------------------------------------
// The whole week, for the board
// ---------------------------------------------------------------------------

export async function scheduleWeekData(db: DbOrTx, ctx: LocationContext, weekStart: string) {
  const end = addDays(weekStart, 6);
  const manage = canWriteSchedule(ctx);
  const [week, shifts, notes, roster, availability, requests, settings, forecast] = await Promise.all([
    getWeek(db, ctx, weekStart),
    shiftsBetween(db, ctx, weekStart, end),
    dayNotesBetween(db, ctx, weekStart, end),
    listRoster(db, ctx),
    db.select().from(staffAvailability).where(eq(staffAvailability.locationId, ctx.locationId)),
    db
      .select()
      .from(employeeRequests)
      .where(
        and(
          eq(employeeRequests.locationId, ctx.locationId),
          inArray(employeeRequests.status, ["pending", "approved"]),
          or(
            and(lte(employeeRequests.startDate, end), gte(sql`coalesce(${employeeRequests.endDate}, ${employeeRequests.startDate})`, weekStart)),
            between(employeeRequests.tradeDate, weekStart, end),
          ),
        ),
      ),
    getScheduleSettings(db, ctx),
    can(ctx, "reports:read") || can(ctx, "labor:read") ? salesForecast(db, ctx, weekStart, 7) : Promise.resolve([]),
  ]);
  const visible = manage || isPublished(week);
  return {
    week,
    published: isPublished(week),
    changedSincePublish: changedSincePublish(week),
    visible,
    shifts: visible ? shifts : [],
    notes,
    roster,
    availability,
    timeOff: requests.filter((r) => r.kind === "time_off"),
    swaps: requests.filter((r) => r.kind === "shift_swap" && r.status === "pending"),
    settings,
    forecast,
  };
}
