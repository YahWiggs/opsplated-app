import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "@/db/client";
import { employeeRequests, memberships, scheduleShifts, scheduleWeeks, staffAvailability, staffMembers, user } from "@/db/schema";
import { dayOfWeek, localDateTime, startOfWeek } from "@/domain/calendar";
import { sameName } from "@/domain/schedule";
import { swapProblems, type SwapMove } from "@/domain/shiftSwap";
import { addDays } from "@/domain/sales/sales";
import { audit, can, canAny, LocationContext, requirePermission, resolveLocationAccess } from "../access";
import { AppError } from "../errors";
import { knownStaffNames, locationToday, optText, owned, parse, rosterId } from "./ops";
import { canSeeSchedule, getScheduleSettings, requireSchedulable, shiftsBetween, touchWeek } from "./schedule";

/**
 * Shift swaps. Someone gives a shift to a teammate, trades it for one of theirs, offers it up as an
 * open shift, or picks up an open one.
 *
 * The order is: the teammate says yes in the app, then a manager approves, then the schedule changes.
 * A store can turn the manager step off, and then a swap both people agreed to goes straight onto the
 * schedule. It still waits for a manager when nobody can vouch for it (the teammate has no login, or
 * someone else sent it), when it leaves the shift with nobody on it, or when it would cause a problem
 * such as overtime or a double booking. A manager's own changes apply right away.
 *
 * A login is whoever a manager matched it to on the employee page. Without a match, names are compared.
 */

type Request = typeof employeeRequests.$inferSelect;
type Shift = typeof scheduleShifts.$inferSelect;

/** What happened to a swap: on the schedule, waiting for the teammate, or waiting for a manager (and why). */
export type SwapOutcome = { state: "done" } | { state: "asked"; cover: string; thenManager: boolean } | { state: "manager"; reasons: string[] };

const manages = (ctx: LocationContext) => can(ctx, "ops:manage");
export const isPickUp = (r: Pick<Request, "kind" | "coverName" | "employeeName">) => r.kind === "shift_swap" && sameName(r.coverName, r.employeeName);

/**
 * Who each login is on the schedule: the employee a manager matched it to on the employee page,
 * else the login's own name. Blank when that name belongs to an employee matched to another login,
 * so nobody is taken for a teammate with the same name.
 */
async function onSchedule(db: DbOrTx, ctx: LocationContext, people: { id: string; name: string }[]): Promise<Map<string, string>> {
  const roster = await db.select({ name: staffMembers.name, userId: staffMembers.userId }).from(staffMembers).where(and(eq(staffMembers.locationId, ctx.locationId), isNotNull(staffMembers.userId)));
  return new Map(people.map((p) => [p.id, roster.find((r) => r.userId === p.id)?.name ?? (roster.some((r) => sameName(r.name, p.name)) ? "" : p.name)]));
}

/** The name the schedule knows a login by, or blank. */
export async function scheduleName(db: DbOrTx, ctx: LocationContext, id: string | null = ctx.userId): Promise<string> {
  if (!id) return "";
  const found = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, id));
  return (await onSchedule(db, ctx, found)).get(id) ?? "";
}

/** Names of the logins that sent these requests, by id. */
export async function senderNames(db: DbOrTx, ctx: LocationContext, ids: (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const found = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, list));
  const names = await onSchedule(db, ctx, found);
  return new Map(found.map((u) => [u.id, names.get(u.id) || u.name]));
}

/** Everyone with a login at this location, by the name the schedule knows them by. */
async function logins(db: DbOrTx, ctx: LocationContext) {
  const found = await db
    .selectDistinct({ id: user.id, name: user.name })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(and(eq(memberships.organizationId, ctx.organizationId), or(eq(memberships.locationId, ctx.locationId), isNull(memberships.locationId))));
  const names = await onSchedule(db, ctx, found);
  return found.map((l) => ({ id: l.id, name: names.get(l.id)! })).filter((l) => l.name);
}

/** Whether someone by this name can sign in and answer a swap. */
async function canAnswer(db: DbOrTx, ctx: LocationContext, name: string) {
  for (const l of (await logins(db, ctx)).filter((x) => sameName(x.name, name))) {
    if (can(await resolveLocationAccess(db, l.id, ctx.locationId), "kitchen:requests")) return true;
  }
  return false;
}

/** People a shift can go to: the active roster, plus names already on recent schedules. */
export async function swapTeam(db: DbOrTx, ctx: LocationContext): Promise<string[]> {
  const known = await knownStaffNames(db, ctx);
  const inactive = await db.select({ name: staffMembers.name }).from(staffMembers).where(and(eq(staffMembers.locationId, ctx.locationId), eq(staffMembers.active, false)));
  const out: string[] = [];
  for (const n of known) if (!inactive.some((i) => sameName(i.name, n)) && !out.some((o) => sameName(o, n))) out.push(n);
  return out;
}

/** Drops shifts in weeks that aren't posted, for anyone who doesn't write the schedule. */
async function onlyPosted<T extends { shiftDate: string }>(db: DbOrTx, ctx: LocationContext, shifts: T[]): Promise<T[]> {
  if (manages(ctx) || !shifts.length) return shifts;
  const { loc } = await locationToday(db, ctx);
  const weeks = await db.select({ weekStart: scheduleWeeks.weekStart }).from(scheduleWeeks).where(and(eq(scheduleWeeks.locationId, ctx.locationId), isNotNull(scheduleWeeks.publishedAt)));
  const posted = new Set(weeks.map((w) => w.weekStart));
  return shifts.filter((s) => posted.has(startOfWeek(s.shiftDate, loc.weekStart)));
}

/**
 * Shifts from today on that this login may see. Someone who can't open the schedule only gets
 * their own and open ones.
 */
export async function upcomingShifts(db: DbOrTx, ctx: LocationContext, days = 60): Promise<Shift[]> {
  const { today } = await locationToday(db, ctx);
  const shifts = await onlyPosted(db, ctx, await shiftsBetween(db, ctx, today, addDays(today, days)));
  if (canSeeSchedule(ctx)) return shifts;
  const me = await scheduleName(db, ctx);
  return shifts.filter((s) => !s.employeeName || sameName(s.employeeName, me));
}

/** The shifts named in these requests, by id. */
export async function requestShifts(db: DbOrTx, ctx: LocationContext, rows: Pick<Request, "shiftId" | "tradeShiftId">[]): Promise<Map<string, Shift>> {
  const ids = [...new Set(rows.flatMap((r) => [r.shiftId, r.tradeShiftId]).filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const found = await db.select().from(scheduleShifts).where(and(eq(scheduleShifts.locationId, ctx.locationId), inArray(scheduleShifts.id, ids)));
  return new Map(found.map((s) => [s.id, s]));
}

/** Who ends up with what. */
function movesOf(r: Pick<Request, "shiftId" | "tradeShiftId" | "coverName" | "employeeName">): SwapMove[] {
  const moves: SwapMove[] = [];
  if (r.shiftId) moves.push({ shiftId: r.shiftId, to: r.coverName?.trim() || null });
  if (r.tradeShiftId) moves.push({ shiftId: r.tradeShiftId, to: r.employeeName });
  return moves;
}

/** Problems a swap would cause, for the manager deciding on it. */
export async function problemsFor(db: DbOrTx, ctx: LocationContext, r: Request): Promise<string[]> {
  const shifts = [...(await requestShifts(db, ctx, [r])).values()];
  const moves = movesOf(r);
  if (!shifts.length || moves.every((m) => !m.to)) return [];
  const { loc } = await locationToday(db, ctx);
  const starts = [...new Set(shifts.map((s) => startOfWeek(s.shiftDate, loc.weekStart)))].sort();
  // One query at a time: this also runs inside a transaction, which has a single connection.
  const weeks: Shift[][] = [];
  for (const w of starts) weeks.push(await shiftsBetween(db, ctx, w, addDays(w, 6)));
  // No pay here: this runs for crew logins too.
  const people = await db
    .select({ name: staffMembers.name, jobTitle: staffMembers.jobTitle, jobs: staffMembers.jobs, minHoursWeek: staffMembers.minHoursWeek, maxHoursWeek: staffMembers.maxHoursWeek, maxDaysWeek: staffMembers.maxDaysWeek })
    .from(staffMembers)
    .where(and(eq(staffMembers.locationId, ctx.locationId), eq(staffMembers.active, true)));
  const staff = people.map((s) => ({ ...s, hourlyRate: null, weeklySalary: null, hireDate: null, jobs: (s.jobs ?? []).map((j) => ({ position: j.position, rate: null })) }));
  const availability = await db.select().from(staffAvailability).where(eq(staffAvailability.locationId, ctx.locationId));
  const timeOff = await db
    .select()
    .from(employeeRequests)
    .where(
      and(
        eq(employeeRequests.locationId, ctx.locationId),
        eq(employeeRequests.kind, "time_off"),
        inArray(employeeRequests.status, ["pending", "approved"]),
        lte(employeeRequests.startDate, addDays(starts[starts.length - 1], 6)),
        gte(sql`coalesce(${employeeRequests.endDate}, ${employeeRequests.startDate})`, starts[0]),
      ),
    );
  const settings = await getScheduleSettings(db, ctx);
  return swapProblems(moves, { weeks, staff, availability, timeOff, weekdayOf: dayOfWeek, overtimeAfter: settings.overtimeAfter });
}

async function requireNotStarted(db: DbOrTx, ctx: LocationContext, shifts: Pick<Shift, "shiftDate" | "startTime">[]) {
  if (manages(ctx)) return;
  const { loc } = await locationToday(db, ctx);
  const now = localDateTime(new Date(), loc.timezone);
  if (shifts.some((s) => `${s.shiftDate} ${s.startTime}` <= `${now.date} ${now.time}`)) throw new AppError("invalid_state", "That shift has already started. Talk to a manager.");
}

/** What about the request no longer matches the schedule, or null when it can still go ahead. */
export function staleReason(r: Request, shift: Shift | undefined, trade: Shift | undefined): "gone" | "moved" | "retimed" | null {
  if (!shift || (r.tradeShiftId && !trade)) return "gone";
  const holder = isPickUp(r) ? null : r.employeeName;
  if (holder === null ? shift.employeeName !== null : !sameName(shift.employeeName, holder)) return "moved";
  if (trade && !sameName(trade.employeeName, r.coverName)) return "moved";
  const same = (s: Shift, date: string | null, from: string | null, to: string | null) => s.shiftDate === date && (from === null || (s.startTime === from && s.endTime === to));
  if (!same(shift, r.startDate, r.fromTime, r.toTime) || (trade && !same(trade, r.tradeDate, r.tradeFromTime, r.tradeToTime))) return "retimed";
  return null;
}

/** Put the swap on the schedule. Both shifts are locked first so two approvals can't both win. */
async function apply(tx: DbOrTx, ctx: LocationContext, r: Request, response: string | null) {
  const ids = [r.shiftId, r.tradeShiftId].filter((x): x is string => !!x);
  await tx.select({ id: scheduleShifts.id }).from(scheduleShifts).where(and(eq(scheduleShifts.locationId, ctx.locationId), inArray(scheduleShifts.id, ids))).orderBy(asc(scheduleShifts.id)).for("update");
  const shifts = await requestShifts(tx, ctx, [r]);
  const stale = staleReason(r, r.shiftId ? shifts.get(r.shiftId) : undefined, r.tradeShiftId ? shifts.get(r.tradeShiftId) : undefined);
  if (stale === "gone") throw new AppError("invalid_state", "That shift was deleted. This request can't go ahead.");
  if (stale === "moved") throw new AppError("invalid_state", "That shift has gone to someone else since this was sent. This request can't go ahead.");
  await requireSchedulable(tx, ctx, ...movesOf(r).map((m) => m.to));
  for (const m of movesOf(r)) {
    await tx
      .update(scheduleShifts)
      .set({ employeeName: m.to, staffMemberId: m.to ? await rosterId(tx, ctx, m.to) : null, updatedAt: new Date() })
      .where(eq(scheduleShifts.id, m.shiftId));
  }
  for (const date of new Set([...shifts.values()].map((s) => s.shiftDate))) await touchWeek(tx, ctx, date);
  await tx
    .update(employeeRequests)
    .set({ status: "approved", response, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() })
    .where(eq(employeeRequests.id, r.id));
  // Anything else waiting on these shifts was about who had them before.
  await tx
    .update(employeeRequests)
    .set({ status: "denied", response: "The shift went to someone else.", decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(employeeRequests.locationId, ctx.locationId),
        eq(employeeRequests.status, "pending"),
        ne(employeeRequests.id, r.id),
        or(inArray(employeeRequests.shiftId, ids), inArray(employeeRequests.tradeShiftId, ids)),
      ),
    );
  await audit(tx, ctx, "shift_swap.applied", "employee_request", r.id, { shiftId: r.shiftId, from: isPickUp(r) ? null : r.employeeName, to: r.coverName, tradeShiftId: r.tradeShiftId });
}

/** Move a pending swap as far as it can go without anyone else. */
async function advance(tx: DbOrTx, ctx: LocationContext, r: Request): Promise<SwapOutcome> {
  const { swapNeedsApproval } = await getScheduleSettings(tx, ctx);
  if (r.coverStatus === "asked") return { state: "asked", cover: r.coverName!, thenManager: swapNeedsApproval };
  if (swapNeedsApproval) return { state: "manager", reasons: [] };
  const reasons: string[] = [];
  if (!r.coverName) reasons.push("nobody is covering it yet");
  else if (!isPickUp(r) && r.coverStatus !== "yes") reasons.push(`${r.coverName} can't confirm it in the app`);
  if (!sameName(await scheduleName(tx, ctx, r.submittedBy), r.employeeName)) reasons.push(`it wasn't sent from ${r.employeeName}'s login`);
  reasons.push(...(await problemsFor(tx, ctx, r)));
  if (reasons.length) return { state: "manager", reasons };
  await apply(tx, ctx, r, null);
  return { state: "done" };
}

const optId = z.preprocess((x) => (x === "" || x === undefined ? null : x), z.string().uuid().nullable());

/**
 * Ask for a swap. `coverName` blank offers the shift to anyone; the same name as `employeeName` picks
 * up an open shift; `tradeShiftId` is the cover's shift taken in return.
 */
export async function requestSwap(db: DbOrTx, ctx: LocationContext, input: { employeeName: string; shiftId: string; coverName?: string | null; tradeShiftId?: string | null; details?: string | null }): Promise<SwapOutcome> {
  requirePermission(ctx, "kitchen:requests");
  const v = parse(
    z.object({
      employeeName: z.string().trim().min(1, "Enter a name").max(80),
      shiftId: z.string().uuid("Pick a shift"),
      coverName: optText(80),
      tradeShiftId: optId,
      details: optText(1000),
    }),
    input,
  );
  return db.transaction(async (tx) => {
    const visible = async (id: string) => {
      const [s] = await onlyPosted(tx, ctx, [await owned(tx, scheduleShifts, id, ctx, "Shift")]);
      if (!s) throw new AppError("not_found", "Shift not found.");
      return s;
    };
    const shift = await visible(v.shiftId);
    const team = [...(await swapTeam(tx, ctx)), ...(await logins(tx, ctx)).map((l) => l.name)];
    const known = (name: string) => {
      const n = team.find((t) => sameName(t, name));
      if (!n) throw new AppError("bad_request", `${name} isn't on the team list. Ask a manager to add them.`);
      return n;
    };
    const employeeName = known(v.employeeName);
    const coverName = v.coverName ? known(v.coverName) : null;
    const pickUp = sameName(coverName, employeeName);

    if (pickUp && shift.employeeName) throw new AppError("invalid_state", sameName(shift.employeeName, employeeName) ? "Pick someone else to take the shift." : "That shift isn't open anymore.");
    if (!pickUp && !shift.employeeName) throw new AppError("invalid_state", "That's an open shift, so there's nobody to swap it from.");
    if (!pickUp && !sameName(shift.employeeName, employeeName)) throw new AppError("bad_request", `${employeeName} isn't on that shift.`);

    let trade: Shift | null = null;
    if (v.tradeShiftId) {
      if (!coverName || pickUp) throw new AppError("bad_request", "Pick who you're trading with.");
      trade = await visible(v.tradeShiftId);
      if (trade.id === shift.id || !sameName(trade.employeeName, coverName)) throw new AppError("bad_request", `${coverName} isn't on that shift.`);
    }
    await requireNotStarted(tx, ctx, trade ? [shift, trade] : [shift]);
    await requireSchedulable(tx, ctx, coverName, trade && employeeName);

    const ids = trade ? [shift.id, trade.id] : [shift.id];
    const waiting = await tx
      .select()
      .from(employeeRequests)
      .where(and(eq(employeeRequests.locationId, ctx.locationId), eq(employeeRequests.status, "pending"), or(inArray(employeeRequests.shiftId, ids), inArray(employeeRequests.tradeShiftId, ids))));
    // Several people can ask for one open shift, but a swap has to be settled before another starts.
    if (waiting.some((w) => !pickUp || sameName(w.employeeName, employeeName))) {
      if (!manages(ctx)) throw new AppError("duplicate", "There's already a request waiting for that shift. Withdraw it first to change it.");
    }

    const me = await scheduleName(tx, ctx);
    const coverStatus = !coverName || pickUp || manages(ctx) ? null : sameName(me, coverName) ? "yes" : (await canAnswer(tx, ctx, coverName)) ? "asked" : null;
    const [r] = await tx
      .insert(employeeRequests)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        kind: "shift_swap",
        employeeName,
        staffMemberId: await rosterId(tx, ctx, employeeName),
        startDate: shift.shiftDate,
        endDate: shift.shiftDate,
        fromTime: shift.startTime,
        toTime: shift.endTime,
        shiftId: shift.id,
        coverName,
        coverStatus,
        coverAnsweredAt: coverStatus === "yes" ? new Date() : null,
        tradeShiftId: trade?.id ?? null,
        tradeDate: trade?.shiftDate ?? null,
        tradeFromTime: trade?.startTime ?? null,
        tradeToTime: trade?.endTime ?? null,
        details: v.details ?? null,
        submittedBy: ctx.userId,
      })
      .returning();
    if (manages(ctx)) {
      await apply(tx, ctx, r, null);
      return { state: "done" };
    }
    return advance(tx, ctx, r);
  });
}

/** Lock a pending request, so two answers at once can't both count. */
async function lockPending(tx: DbOrTx, ctx: LocationContext, id: string) {
  await owned(tx, employeeRequests, id, ctx, "Request");
  const [row] = await tx.select().from(employeeRequests).where(eq(employeeRequests.id, id)).for("update");
  if (!row || row.status !== "pending") throw new AppError("invalid_state", "This request was already answered.");
  return row;
}

/** The teammate named in a swap says yes or no. A yes can be taken back until a manager approves. */
export async function answerSwap(db: DbOrTx, ctx: LocationContext, id: string, yes: boolean): Promise<SwapOutcome | { state: "declined" }> {
  requirePermission(ctx, "kitchen:requests");
  return db.transaction(async (tx) => {
    const row = await lockPending(tx, ctx, id);
    if (row.kind !== "shift_swap" || !row.coverStatus || !sameName(await scheduleName(tx, ctx), row.coverName)) throw new AppError("forbidden", "Only the person asked can answer this.");
    if (!yes) {
      await tx
        .update(employeeRequests)
        .set({ status: "denied", coverStatus: "no", coverAnsweredAt: new Date(), response: `${row.coverName} can't do it.`, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() })
        .where(eq(employeeRequests.id, id));
      await audit(tx, ctx, "shift_swap.declined", "employee_request", id);
      return { state: "declined" };
    }
    const found = await requestShifts(tx, ctx, [row]);
    const shifts = await onlyPosted(tx, ctx, [...found.values()]);
    const stale = shifts.length < found.size ? "gone" : staleReason(row, found.get(row.shiftId!), row.tradeShiftId ? found.get(row.tradeShiftId) : undefined);
    if (stale) throw new AppError("invalid_state", `The schedule changed after this was sent. Ask ${row.employeeName} to send it again.`);
    await requireNotStarted(tx, ctx, shifts);
    const [r] = await tx.update(employeeRequests).set({ coverStatus: "yes", coverAnsweredAt: new Date(), updatedAt: new Date() }).where(eq(employeeRequests.id, id)).returning();
    await audit(tx, ctx, "shift_swap.accepted", "employee_request", id);
    return advance(tx, ctx, r);
  });
}

/** A manager approves or denies any employee request. Approving a swap changes the schedule. */
export async function decideRequest(db: DbOrTx, ctx: LocationContext, id: string, decision: "approved" | "denied", response: string | null) {
  requirePermission(ctx, "ops:manage");
  const note = response?.trim() || null;
  await db.transaction(async (tx) => {
    const row = await lockPending(tx, ctx, id);
    if (decision === "approved" && row.kind === "shift_swap" && row.shiftId) await apply(tx, ctx, row, note);
    else await tx.update(employeeRequests).set({ status: decision, response: note, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() }).where(eq(employeeRequests.id, id));
    await audit(tx, ctx, `employee_request.${decision}`, "employee_request", id);
  });
}

/** Requests waiting on this login: teammates asking them to cover, plus everything a manager has to answer. */
export async function requestsWaiting(db: DbOrTx, ctx: LocationContext): Promise<{ asked: number; toApprove: number }> {
  if (!canAny(ctx, "kitchen:requests", "ops:manage")) return { asked: 0, toApprove: 0 };
  const me = await scheduleName(db, ctx);
  const rows = await db
    .select({ coverName: employeeRequests.coverName, coverStatus: employeeRequests.coverStatus })
    .from(employeeRequests)
    .where(and(eq(employeeRequests.locationId, ctx.locationId), eq(employeeRequests.status, "pending")));
  return {
    asked: rows.filter((r) => r.coverStatus === "asked" && sameName(r.coverName, me)).length,
    toApprove: manages(ctx) ? rows.filter((r) => r.coverStatus !== "asked").length : 0,
  };
}
