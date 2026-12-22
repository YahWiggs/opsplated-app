import { and, asc, eq, gte, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, DbOrTx } from "@/db/client";
import { scheduleSettings, staffMembers, timeEntries, user } from "@/db/schema";
import { businessDate, localDateTime } from "@/domain/calendar";
import { ZERO, type Decimal } from "@/domain/money";
import { sameName } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { compareDay, entryHours, MISSED_AFTER_HOURS, missedClockOut, typedTimes, wholeMinute, workDateFor, type DayComparison } from "@/domain/timeClock";
import { audit, can, canAny, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { DATE, locationToday, optText, owned, parse, TIME } from "./ops";
import { getWeek, isPublished, shiftsBetween } from "./schedule";

/**
 * The time clock: people clock in and out from their own login, a manager can do it for anyone and
 * fix missed ones, and the hours are compared to the schedule.
 *
 * Hours only. Labor cost comes from labor files, so nothing here is priced or added to it, and no
 * pay is returned to any login. A missed clock-out counts as no hours until a manager fixes it: a
 * guessed time would look like a real one.
 */

type Entry = typeof timeEntries.$inferSelect;
type Shift = Awaited<ReturnType<typeof shiftsBetween>>[number];

export const canSeeEveryonesHours = (ctx: LocationContext) => canAny(ctx, "ops:manage", "labor:read");

/** When this store turned the clock on, or null when it's off. */
export async function timeClockSince(db: DbOrTx, ctx: LocationContext): Promise<Date | null> {
  const [row] = await db.select({ since: scheduleSettings.timeClockSince }).from(scheduleSettings).where(eq(scheduleSettings.locationId, ctx.locationId));
  return row?.since ?? null;
}

/** Turn the clock on or off. Hours already recorded are kept. */
export async function setTimeClock(db: DbOrTx, ctx: LocationContext, on: boolean, now = new Date()) {
  requirePermission(ctx, "ops:manage");
  if (on && (await timeClockSince(db, ctx))) return;
  const since = on ? now : null;
  await db
    .insert(scheduleSettings)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, timeClockSince: since })
    .onConflictDoUpdate({ target: scheduleSettings.locationId, set: { timeClockSince: since, updatedAt: now } });
  await audit(db, ctx, on ? "time_clock.on" : "time_clock.off", "location", ctx.locationId);
}

async function requireOn(db: DbOrTx, ctx: LocationContext) {
  if (!(await timeClockSince(db, ctx))) throw new AppError("invalid_state", "The time clock is off for this store.");
}

/**
 * The employee this login belongs to: the one a manager matched it to, else an active employee with
 * the same name who isn't matched to another login.
 */
export async function myStaff(db: DbOrTx, ctx: LocationContext): Promise<{ id: string; name: string } | null> {
  const rows = await db
    .select({ id: staffMembers.id, name: staffMembers.name, userId: staffMembers.userId })
    .from(staffMembers)
    .where(and(eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId), eq(staffMembers.active, true)));
  const linked = rows.find((r) => r.userId === ctx.userId);
  if (linked) return { id: linked.id, name: linked.name };
  const [me] = await db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
  const named = rows.find((r) => !r.userId && sameName(r.name, me?.name));
  return named ? { id: named.id, name: named.name } : null;
}

/** Lock the employee, so two taps at once can't make two clock-ins. */
async function lockStaff(tx: DbOrTx, ctx: LocationContext, staffId: string) {
  await owned(tx, staffMembers, staffId, ctx, "Employee");
  const [staff] = await tx.select().from(staffMembers).where(eq(staffMembers.id, staffId)).for("update");
  return staff;
}

/** The person being clocked: yourself, or anyone when you run the kitchen. */
async function whoToClock(tx: DbOrTx, ctx: LocationContext, staffId: string | null) {
  await requireOn(tx, ctx);
  const me = await myStaff(tx, ctx);
  if (staffId && staffId !== me?.id) requirePermission(ctx, "ops:manage");
  const id = staffId ?? me?.id;
  if (!id) throw new AppError("invalid_state", "Your login isn't matched to anyone on the employee list. Ask a manager to match it.");
  const staff = await lockStaff(tx, ctx, id);
  if (!staff.active) throw new AppError("invalid_state", `${staff.name} is inactive. Reactivate them first.`);
  return staff;
}

async function openEntry(db: DbOrTx, staffId: string, now: Date): Promise<Entry | null> {
  const rows = await db.select().from(timeEntries).where(and(eq(timeEntries.staffMemberId, staffId), isNull(timeEntries.clockOut)));
  return rows.find((e) => !missedClockOut(e, now)) ?? null;
}

/** The schedule day a clock-in counts toward for this person. */
async function workDate(db: DbOrTx, ctx: LocationContext, name: string, clockIn: Date) {
  const { loc } = await locationToday(db, ctx);
  const near = localDateTime(clockIn, loc.timezone).date;
  const shifts = (await shiftsBetween(db, ctx, addDays(near, -1), addDays(near, 1))).filter((s) => sameName(s.employeeName, name));
  return workDateFor(clockIn, shifts, loc.timezone, loc.businessDayCutoff);
}

/** Clock in yourself (no staffId) or, with ops:manage, someone else. Returns their name. */
export async function clockIn(db: Db, ctx: LocationContext, staffId: string | null, at = new Date()) {
  return db.transaction(async (tx) => {
    const staff = await whoToClock(tx, ctx, staffId);
    if (await openEntry(tx, staff.id, at)) throw new AppError("invalid_state", `${staff.name} is already clocked in.`);
    const now = wholeMinute(at);
    await tx.insert(timeEntries).values({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      staffMemberId: staff.id,
      workDate: await workDate(tx, ctx, staff.name, now),
      clockIn: now,
      clockInBy: ctx.userId,
    });
    return staff.name;
  });
}

export async function clockOut(db: Db, ctx: LocationContext, staffId: string | null, at = new Date()) {
  return db.transaction(async (tx) => {
    const staff = await whoToClock(tx, ctx, staffId);
    const open = await openEntry(tx, staff.id, at);
    if (!open) throw new AppError("invalid_state", `${staff.name} isn't clocked in.`);
    await tx.update(timeEntries).set({ clockOut: wholeMinute(at), clockOutBy: ctx.userId, updatedAt: new Date() }).where(eq(timeEntries.id, open.id));
    return staff.name;
  });
}

export interface TimeEntryInput {
  staffId: string;
  /** The calendar day they clocked in. */
  date: string;
  inTime: string;
  /** Blank while they're still working. */
  outTime: string;
  breakMinutes: string;
  note: string;
}

const entryTimes = (e: Pick<Entry, "clockIn" | "clockOut" | "breakMinutes" | "workDate">) => ({
  in: e.clockIn.toISOString(),
  out: e.clockOut?.toISOString() ?? null,
  breakMinutes: e.breakMinutes,
  workDate: e.workDate,
});

/** A manager adds a missed clock-in or corrects one. The old and new times are kept in the audit log. */
export async function saveTimeEntry(db: Db, ctx: LocationContext, id: string | null, input: TimeEntryInput, now = new Date()) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      staffId: z.string().uuid("Pick an employee"),
      date: DATE,
      inTime: TIME,
      outTime: z.preprocess((x) => (x === "" ? null : x), TIME.nullable()),
      breakMinutes: z.preprocess((x) => (x === "" ? 0 : x), z.coerce.number().int().min(0, "Break can't be negative").max(240, "Break is at most 240 minutes")),
      note: optText(300),
    }),
    input,
  );
  await db.transaction(async (tx) => {
    await requireOn(tx, ctx);
    const staff = await lockStaff(tx, ctx, v.staffId);
    const prev = id ? await owned(tx, timeEntries, id, ctx, "Clock-in") : null;
    if (prev && prev.staffMemberId !== staff.id) throw new AppError("bad_request", "That clock-in belongs to someone else.");
    const { loc } = await locationToday(tx, ctx);
    const t = typedTimes(v.date, v.inTime, v.outTime, loc.timezone);
    if (v.outTime === v.inTime) throw new AppError("bad_request", "Clock-in and clock-out are the same time.");
    if (t.clockIn > now || (t.clockOut && t.clockOut > now)) throw new AppError("bad_request", "That time hasn't happened yet.");
    const next = { ...t, breakMinutes: v.breakMinutes };
    if (missedClockOut(next, now)) throw new AppError("bad_request", "Enter a clock-out time.");
    if (t.clockOut && t.clockOut.getTime() - t.clockIn.getTime() <= v.breakMinutes * 60_000) throw new AppError("bad_request", "The break is longer than the time worked.");

    const others = await tx
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.staffMemberId, staff.id), gte(timeEntries.clockIn, new Date(t.clockIn.getTime() - 48 * 3_600_000)), lte(timeEntries.clockIn, t.clockOut ?? now), id ? ne(timeEntries.id, id) : undefined));
    // A missed clock-out only takes up the moment it started; its end isn't known.
    const endOf = (e: { clockIn: Date; clockOut: Date | null; breakMinutes: number }) => (e.clockOut ?? (missedClockOut(e, now) ? e.clockIn : now)).getTime();
    const end = endOf(next);
    if (others.some((o) => o.clockIn.getTime() < end && endOf(o) > t.clockIn.getTime()) || (!t.clockOut && (others.some((o) => !o.clockOut && !missedClockOut(o, now))))) {
      throw new AppError("overlap", `${staff.name} already has hours during that time. Change those first.`);
    }

    const values = { ...next, workDate: await workDate(tx, ctx, staff.name, t.clockIn), note: v.note ?? null, editedBy: ctx.userId, editedAt: now, updatedAt: now };
    if (prev) {
      await tx.update(timeEntries).set(values).where(eq(timeEntries.id, prev.id));
      await audit(tx, ctx, "time_entry.changed", "time_entry", prev.id, { employee: staff.name, before: entryTimes(prev), after: entryTimes(values) });
    } else {
      const [row] = await tx.insert(timeEntries).values({ ...values, organizationId: ctx.organizationId, locationId: ctx.locationId, staffMemberId: staff.id }).returning({ id: timeEntries.id });
      await audit(tx, ctx, "time_entry.added", "time_entry", row.id, { employee: staff.name, after: entryTimes(values) });
    }
  });
}

export async function deleteTimeEntry(db: Db, ctx: LocationContext, id: string) {
  requirePermission(ctx, "ops:manage");
  await db.transaction(async (tx) => {
    const e = await owned(tx, timeEntries, id, ctx, "Clock-in");
    await tx.delete(timeEntries).where(eq(timeEntries.id, id));
    await audit(tx, ctx, "time_entry.deleted", "time_entry", id, { staffId: e.staffMemberId, before: entryTimes(e) });
  });
}

/** Shifts this login may compare against: posted weeks only, unless they write the schedule. */
async function visibleShifts(db: DbOrTx, ctx: LocationContext, weekStart: string, from: string, to: string): Promise<Shift[]> {
  if (!can(ctx, "ops:manage") && !isPublished(await getWeek(db, ctx, weekStart))) return [];
  return shiftsBetween(db, ctx, from, to);
}

/** What the clock-in card shows the signed-in person. Null when the store's clock is off. */
export async function myClock(db: DbOrTx, ctx: LocationContext, now = new Date()) {
  if (!(await timeClockSince(db, ctx))) return null;
  const me = await myStaff(db, ctx);
  if (!me) return { me: null, open: null, missed: null, shifts: [] };
  const { today, weekStart } = await locationToday(db, ctx, now);
  const mine = await db.select().from(timeEntries).where(and(eq(timeEntries.staffMemberId, me.id), isNull(timeEntries.clockOut))).orderBy(asc(timeEntries.clockIn));
  return {
    me,
    open: mine.find((e) => !missedClockOut(e, now)) ?? null,
    missed: mine.filter((e) => missedClockOut(e, now)).at(-1) ?? null,
    shifts: (await visibleShifts(db, ctx, weekStart, today, today)).filter((s) => sameName(s.employeeName, me.name)),
  };
}

export interface HoursDay extends DayComparison {
  date: string;
  shifts: Shift[];
  entries: (Entry & { hours: Decimal; missed: boolean })[];
}

export interface HoursPerson {
  /** Null for a name on the schedule that isn't on the employee list, so they can't clock in. */
  staffId: string | null;
  name: string;
  active: boolean;
  scheduled: Decimal;
  worked: Decimal;
  /** Over finished days only, so a week in progress doesn't look short. Null when no day is finished. */
  difference: Decimal | null;
  toFix: number;
  days: HoursDay[];
}

/** A week of hours worked against hours scheduled. Without a view of the team's hours, only your own. */
export async function hoursWeek(db: DbOrTx, ctx: LocationContext, weekStart: string, now = new Date()) {
  const end = addDays(weekStart, 6);
  const everyone = canSeeEveryonesHours(ctx);
  const me = await myStaff(db, ctx);
  const { loc } = await locationToday(db, ctx, now);
  const [since, shifts, rows, staff] = await Promise.all([
    timeClockSince(db, ctx),
    visibleShifts(db, ctx, weekStart, weekStart, end),
    db.select().from(timeEntries).where(and(eq(timeEntries.locationId, ctx.locationId), gte(timeEntries.workDate, weekStart), lte(timeEntries.workDate, end))).orderBy(asc(timeEntries.clockIn)),
    db.select({ id: staffMembers.id, name: staffMembers.name, active: staffMembers.active }).from(staffMembers).where(eq(staffMembers.locationId, ctx.locationId)).orderBy(asc(sql`lower(${staffMembers.name})`)),
  ]);
  const people: { staffId: string | null; name: string; active: boolean }[] = staff
    .filter((s) => (everyone ? s.active || rows.some((e) => e.staffMemberId === s.id) || shifts.some((x) => sameName(x.employeeName, s.name)) : s.id === me?.id))
    .map((s) => ({ staffId: s.id, name: s.name, active: s.active }));
  if (everyone) {
    for (const s of shifts) if (s.employeeName && !people.some((p) => sameName(p.name, s.employeeName))) people.push({ staffId: null, name: s.employeeName, active: true });
  }
  const out: HoursPerson[] = people.map((p) => {
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekStart, i);
      const mine = shifts.filter((s) => s.shiftDate === date && sameName(s.employeeName, p.name));
      const entries = rows.filter((e) => e.staffMemberId === p.staffId && e.workDate === date);
      return {
        date,
        shifts: mine,
        entries: entries.map((e) => ({ ...e, hours: entryHours(e, now), missed: missedClockOut(e, now) })),
        ...compareDay(mine, entries, now, loc.timezone, since),
      };
    });
    const total = (f: (d: HoursDay) => Decimal | null) => days.reduce((t, d) => t.plus(f(d) ?? 0), ZERO);
    return { ...p, days, scheduled: total((d) => d.scheduled), worked: total((d) => d.worked), difference: days.some((d) => d.difference) ? total((d) => d.difference) : null, toFix: days.filter((d) => d.needsFix).length };
  });
  return { since, me, timezone: loc.timezone, today: businessDate(now, loc.timezone, loc.businessDayCutoff), people: out };
}

/** Missed clock-outs still waiting for a manager, oldest first, from any week. */
export async function missedClockOuts(db: DbOrTx, ctx: LocationContext, now = new Date()) {
  requirePermission(ctx, "ops:manage");
  return db
    .select({ id: timeEntries.id, staffId: timeEntries.staffMemberId, name: staffMembers.name, workDate: timeEntries.workDate })
    .from(timeEntries)
    .innerJoin(staffMembers, eq(staffMembers.id, timeEntries.staffMemberId))
    .where(and(eq(timeEntries.locationId, ctx.locationId), isNull(timeEntries.clockOut), lte(timeEntries.clockIn, new Date(now.getTime() - MISSED_AFTER_HOURS * 3_600_000))))
    .orderBy(asc(timeEntries.clockIn))
    .limit(50);
}
