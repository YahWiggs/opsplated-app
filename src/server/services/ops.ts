import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { DbOrTx } from "@/db/client";
import {
  budgetItems,
  ingredients,
  menuItems,
  recipes,
  employeeRequests,
  kitchenSettings,
  locations,
  prepEntries,
  prepItems,
  purchasePostings,
  scheduleShifts,
  staffMembers,
  tempCheckpoints,
  tempReadings,
  vendors,
  wasteEntries,
} from "@/db/schema";
import { businessDate, dayOfWeek, startOfWeek } from "@/domain/calendar";
import { parseAmount } from "@/domain/money";
import { DEFAULT_TEMP_CHECKS, MAX_TEMP_CHECKS, parseCheckpointLine, splitItemNames, TEMP_DEFAULTS, TempCheck, tempInRange } from "@/domain/ops";
import { addDays } from "@/domain/sales/sales";
import { CountAt, CoverSettings, estimatePrep, HISTORY_WEEKS, PrepEstimate, sourceConversion } from "@/domain/inventory/prepEstimate";
import { closedDays, prepDaysFor } from "./closures";
import { loadRecipeBook, salesNodeUsage } from "./recipes";
import { audit, can, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";

/**
 * Kitchen operations: temp logs, schedule, waste, employee requests, prep chart and budget.
 * Every query is scoped to ctx.locationId; ids from the client are only ever matched
 * together with the caller's location.
 */

export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");
export const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time");
export const optText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().optional());
export const optDate = z.preprocess((v) => (v === "" || v === undefined ? null : v), DATE.nullable());

export function amount(raw: unknown, field: string, opts: { required?: boolean; min?: number } = {}): string | null {
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    if (opts.required) throw new AppError("bad_request", `Enter ${field}.`);
    return null;
  }
  const d = parseAmount(raw);
  if (!d) throw new AppError("bad_request", `${field[0].toUpperCase()}${field.slice(1)} must be a number.`);
  if (opts.min !== undefined && d.lt(opts.min)) throw new AppError("bad_request", `${field[0].toUpperCase()}${field.slice(1)} can't be below ${opts.min}.`);
  return d.toString();
}

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new AppError("bad_request", `Check ${i.path.join(".") || "the form"}: ${i.message}`);
  }
  return r.data;
}

export async function locationToday(db: DbOrTx, ctx: LocationContext, now = new Date()) {
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(now, loc.timezone, loc.businessDayCutoff);
  return { loc, today, weekStart: startOfWeek(today, loc.weekStart) };
}

/** The location's kitchen settings, with defaults when none are saved. */
export async function getKitchenSettings(db: DbOrTx, ctx: LocationContext) {
  const [row] = await db.select().from(kitchenSettings).where(eq(kitchenSettings.locationId, ctx.locationId));
  const checks: TempCheck[] = row?.tempChecks?.length ? row.tempChecks : DEFAULT_TEMP_CHECKS;
  return {
    checks,
    lateAfterMinutes: row?.lateAfterMinutes ?? 60,
    hidden: new Set(row?.hiddenFeatures ?? []),
    muted: new Set(row?.mutedAlerts ?? []),
    prep: {
      countAt: (row?.prepCountAt ?? "open") as CountAt,
      coverUntil: row?.prepCoverUntil ?? "14:00",
      coverShare: row?.prepCoverShare ?? 60,
      cushionPct: row?.prepCushionPct ?? 10,
      hidden: new Set(row?.prepHidden ?? []),
      everyday: row?.prepDefault ? new Set(row.prepDefault) : null,
    },
  };
}

export async function upsertKitchenSettings(
  db: DbOrTx,
  ctx: LocationContext,
  values: Partial<Pick<
      typeof kitchenSettings.$inferInsert,
      "tempChecks" | "lateAfterMinutes" | "hiddenFeatures" | "mutedAlerts" | "prepCountAt" | "prepCoverUntil" | "prepCoverShare" | "prepCushionPct" | "prepDefault"
    >>,
) {
  requirePermission(ctx, "ops:manage");
  await db
    .insert(kitchenSettings)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, ...values })
    .onConflictDoUpdate({ target: kitchenSettings.locationId, set: { ...values, updatedAt: new Date() } });
}

/** Save the day's temp checks: 1 to 6, each with a name and a time, in time order. */
export async function saveTempChecks(db: DbOrTx, ctx: LocationContext, rows: { label: string; time: string }[], lateAfterMinutes: number) {
  const filled = rows.filter((r) => r.label.trim() || r.time.trim());
  if (filled.length === 0) throw new AppError("bad_request", "Keep at least one check.");
  if (filled.length > MAX_TEMP_CHECKS) throw new AppError("bad_request", `Use at most ${MAX_TEMP_CHECKS} checks.`);
  const checks = filled.map((r, i) => {
    const label = r.label.trim().slice(0, 30);
    if (!label) throw new AppError("bad_request", `Name check ${i + 1}.`);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) throw new AppError("bad_request", `Give ${label} a time.`);
    return { label, time: r.time };
  });
  checks.sort((a, b) => (a.time < b.time ? -1 : 1));
  if (!Number.isInteger(lateAfterMinutes) || lateAfterMinutes < 0 || lateAfterMinutes > 600) throw new AppError("bad_request", "Late after must be 0 to 600 minutes.");
  await upsertKitchenSettings(db, ctx, { tempChecks: checks.map((c, i) => ({ round: i + 1, ...c })), lateAfterMinutes });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LocationTable = PgTableWithColumns<any> & { id: AnyPgColumn; locationId: AnyPgColumn };

/** Load a row by id only if it belongs to the caller's location. */
export async function owned<T extends LocationTable>(db: DbOrTx, table: T, id: string, ctx: LocationContext, what: string): Promise<T["$inferSelect"]> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("not_found", `${what} not found.`);
  const [row] = await db.select().from(table as LocationTable).where(and(eq(table.id, id), eq(table.locationId, ctx.locationId)));
  if (!row) throw new AppError("not_found", `${what} not found.`);
  return row;
}

// ---------------------------------------------------------------------------
// Temp logs
// ---------------------------------------------------------------------------

const KINDS = ["cold_hold", "freezer", "hot_hold", "cooking", "receiving", "other"] as const;

export async function listCheckpoints(db: DbOrTx, ctx: LocationContext, includeInactive = false) {
  const rows = await db
    .select()
    .from(tempCheckpoints)
    .where(eq(tempCheckpoints.locationId, ctx.locationId))
    .orderBy(asc(tempCheckpoints.sortOrder), asc(tempCheckpoints.name));
  return includeInactive ? rows : rows.filter((r) => r.active);
}

/** Which checks an item is on. Empty or every check means all checks (stored as null). */
function checkpointRounds(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const r = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_TEMP_CHECKS))].sort();
  return r.length === 0 ? null : r;
}

const MAX_ITEM_NAME = 80;
const MAX_STATION = 40;
const MAX_ITEMS_AT_ONCE = 200;

type NewCheckpoint = Omit<typeof tempCheckpoints.$inferInsert, "organizationId" | "locationId" | "sortOrder">;

/** Insert items at the end of the order, skipping ones already on the list at the same station. Returns how many were added. */
async function insertCheckpoints(db: DbOrTx, ctx: LocationContext, items: NewCheckpoint[]) {
  if (items.length > MAX_ITEMS_AT_ONCE) throw new AppError("bad_request", `Add up to ${MAX_ITEMS_AT_ONCE} items at a time.`);
  const existing = await listCheckpoints(db, ctx, true);
  const key = (c: { station?: string | null; name: string }) => `${(c.station ?? "").toLowerCase()}|${c.name.toLowerCase()}`;
  const seen = new Set(existing.map(key));
  let order = existing.reduce((m, c) => Math.max(m, c.sortOrder + 1), 0);
  const rows = [];
  for (const item of items) {
    if (item.name.length > MAX_ITEM_NAME) throw new AppError("bad_request", `"${item.name.slice(0, 30)}…" is too long. Keep each item under ${MAX_ITEM_NAME} characters, with a comma or a new line between items.`);
    if (item.station && item.station.length > MAX_STATION) throw new AppError("bad_request", `The station "${item.station.slice(0, 30)}…" is too long. Keep it under ${MAX_STATION} characters.`);
    if (seen.has(key(item))) continue;
    seen.add(key(item));
    rows.push({ ...item, organizationId: ctx.organizationId, locationId: ctx.locationId, sortOrder: order++ });
  }
  if (rows.length === 0) throw new AppError("bad_request", "Nothing new to add. Put a comma or a new line between items.");
  await db.insert(tempCheckpoints).values(rows);
  return rows.length;
}

/** Add one item, or several separated by commas that share the same station, type and safe range. Returns how many were added. */
export async function addCheckpointItems(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown> & { name: string }) {
  const names = splitItemNames(input.name);
  if (names.length <= 1) {
    await saveCheckpoint(db, ctx, null, { ...input, name: names[0] ?? "" });
    return 1;
  }
  requirePermission(ctx, "kitchen:temps");
  const shared = checkpointValues({ ...input, name: names[0].slice(0, MAX_ITEM_NAME) });
  return insertCheckpoints(db, ctx, names.map((name) => ({ ...shared, name })));
}

function checkpointValues(input: Record<string, unknown>) {
  const v = parse(
    z.object({ name: z.string().trim().min(1).max(MAX_ITEM_NAME), kind: z.enum(KINDS), active: z.boolean(), station: optText(MAX_STATION), instructions: optText(200) }),
    input,
  );
  const values = {
    name: v.name,
    kind: v.kind,
    active: v.active,
    station: v.station ?? null,
    instructions: v.instructions ?? null,
    rounds: checkpointRounds(input.rounds),
    minF: amount(input.minF, "the low limit"),
    maxF: amount(input.maxF, "the high limit"),
  };
  if (values.minF && values.maxF && Number(values.minF) > Number(values.maxF)) throw new AppError("bad_request", "The low limit is above the high limit.");
  return values;
}

/** Staff set up the items they temp, so any role that logs temps can add or edit them. */
export async function saveCheckpoint(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "kitchen:temps");
  const values = checkpointValues(input);
  if (id) {
    await owned(db, tempCheckpoints, id, ctx, "Checkpoint");
    await db.update(tempCheckpoints).set({ ...values, updatedAt: new Date() }).where(eq(tempCheckpoints.id, id));
    return id;
  }
  const [{ n }] = await db
    .select({ n: sql<number>`coalesce(max(${tempCheckpoints.sortOrder}) + 1, 0)::int` })
    .from(tempCheckpoints)
    .where(eq(tempCheckpoints.locationId, ctx.locationId));
  const [row] = await db
    .insert(tempCheckpoints)
    .values({ ...values, organizationId: ctx.organizationId, locationId: ctx.locationId, sortOrder: n })
    .returning({ id: tempCheckpoints.id });
  return row.id;
}

/**
 * Add many items at once, one per line or separated by commas ("Station: Item, Item"), at the end of the order,
 * with the type's default safe range. Names already on the list are skipped.
 */
export async function addCheckpoints(db: DbOrTx, ctx: LocationContext, text: string, kind: string) {
  requirePermission(ctx, "kitchen:temps");
  const k = parse(z.enum(KINDS), kind);
  const items = text.split(/\r?\n/).flatMap((line) => {
    const p = parseCheckpointLine(line);
    if (!p) return [];
    return splitItemNames(p.name).map((name) => ({ name, station: p.station, kind: k, minF: TEMP_DEFAULTS[k].min, maxF: TEMP_DEFAULTS[k].max }));
  });
  return insertCheckpoints(db, ctx, items);
}

/** Move a checkpoint one place up or down the walk-through order. */
export async function moveCheckpoint(db: DbOrTx, ctx: LocationContext, id: string, direction: "up" | "down") {
  requirePermission(ctx, "kitchen:temps");
  await owned(db, tempCheckpoints, id, ctx, "Checkpoint");
  const list = await listCheckpoints(db, ctx, true);
  const i = list.findIndex((c) => c.id === id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  for (let k = 0; k < list.length; k++) {
    if (list[k].sortOrder !== k) await db.update(tempCheckpoints).set({ sortOrder: k }).where(eq(tempCheckpoints.id, list[k].id));
  }
}

export interface ReadingInput {
  checkpointId: string;
  tempF: string;
  correctiveAction?: string | null;
}

/** Log several readings at once (one round of checks). Out-of-range readings need a corrective action. */
export async function logReadings(db: DbOrTx, ctx: LocationContext, round: number, readings: ReadingInput[], initials: string | null) {
  requirePermission(ctx, "kitchen:temps");
  const { checks } = await getKitchenSettings(db, ctx);
  if (!checks.some((c) => c.round === round)) throw new AppError("bad_request", "Pick which check this is.");
  if (!initials?.trim()) throw new AppError("bad_request", "Enter your initials.");
  const filled = readings.filter((r) => r.tempF.trim() !== "");
  if (filled.length === 0) throw new AppError("bad_request", "Enter at least one temperature.");
  const { loc } = await locationToday(db, ctx);
  const now = new Date();
  const date = businessDate(now, loc.timezone, loc.businessDayCutoff);
  const cps = await listCheckpoints(db, ctx, true);
  const out: { name: string; inRange: boolean }[] = [];
  const values = filled.map((r) => {
    const cp = cps.find((c) => c.id === r.checkpointId);
    if (!cp) throw new AppError("not_found", "Checkpoint not found.");
    const t = amount(r.tempF, `the ${cp.name} temperature`, { required: true })!;
    const inRange = tempInRange(t, cp.minF, cp.maxF);
    const action = r.correctiveAction?.trim() || null;
    if (!inRange && !action) throw new AppError("bad_request", `${cp.name} is out of range. Say what was done about it (moved product, adjusted unit, discarded…).`);
    out.push({ name: cp.name, inRange });
    return {
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      checkpointId: cp.id,
      businessDate: date,
      round,
      takenAt: now,
      tempF: t,
      minF: cp.minF,
      maxF: cp.maxF,
      inRange,
      correctiveAction: action,
      initials: initials?.trim().slice(0, 8) || null,
      loggedBy: ctx.userId,
    };
  });
  await db.insert(tempReadings).values(values);
  return out;
}

export async function readingsForDate(db: DbOrTx, ctx: LocationContext, date: string) {
  return db
    .select({ r: tempReadings, name: tempCheckpoints.name, kind: tempCheckpoints.kind })
    .from(tempReadings)
    .innerJoin(tempCheckpoints, eq(tempCheckpoints.id, tempReadings.checkpointId))
    .where(and(eq(tempReadings.locationId, ctx.locationId), eq(tempReadings.businessDate, date)))
    .orderBy(desc(tempReadings.takenAt), asc(tempCheckpoints.sortOrder));
}

export async function recentTempDays(db: DbOrTx, ctx: LocationContext, from: string) {
  return db
    .select({
      date: tempReadings.businessDate,
      readings: sql<number>`count(*)::int`,
      outOfRange: sql<number>`count(*) filter (where not ${tempReadings.inRange})::int`,
    })
    .from(tempReadings)
    .where(and(eq(tempReadings.locationId, ctx.locationId), gte(tempReadings.businessDate, from)))
    .groupBy(tempReadings.businessDate)
    .orderBy(desc(tempReadings.businessDate));
}

/** The roster entry with this name at the caller's location, if any. */
export async function rosterId(db: DbOrTx, ctx: LocationContext, name: string): Promise<string | null> {
  const [row] = await db
    .select({ id: staffMembers.id })
    .from(staffMembers)
    .where(and(eq(staffMembers.locationId, ctx.locationId), sql`lower(${staffMembers.name}) = lower(${name})`))
    .orderBy(desc(staffMembers.active))
    .limit(1);
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export async function shiftsForWeek(db: DbOrTx, ctx: LocationContext, weekStart: string) {
  return db
    .select()
    .from(scheduleShifts)
    .where(and(eq(scheduleShifts.locationId, ctx.locationId), gte(scheduleShifts.shiftDate, weekStart), lte(scheduleShifts.shiftDate, addDays(weekStart, 6))))
    .orderBy(asc(scheduleShifts.shiftDate), asc(scheduleShifts.startTime), asc(scheduleShifts.employeeName));
}

/** Active roster names plus names used on recent schedules and requests, for the name picker. */
export async function knownStaffNames(db: DbOrTx, ctx: LocationContext) {
  const rows = await db.execute<{ name: string }>(sql`
    select name from staff_members where location_id = ${ctx.locationId} and active
    union
    select distinct employee_name as name from schedule_shifts where location_id = ${ctx.locationId} and employee_name is not null and shift_date >= current_date - 120
    union
    select distinct employee_name from employee_requests where location_id = ${ctx.locationId} and created_at >= now() - interval '120 days'
    order by 1`);
  return rows.rows.map((r) => r.name);
}

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

const REASONS = ["expired", "spoiled", "dropped", "overcooked", "prep_error", "customer_return", "other"] as const;

export async function logWaste(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown>) {
  requirePermission(ctx, "kitchen:waste");
  const v = parse(
    z.object({
      businessDate: DATE,
      item: z.string().trim().min(1, "Enter what was wasted").max(120),
      unit: z.string().trim().min(1, "Enter a unit").max(30),
      reason: z.enum(REASONS),
      notes: optText(300),
    }),
    input,
  );
  const { today } = await locationToday(db, ctx);
  if (v.businessDate > today) throw new AppError("bad_request", "That date is in the future.");
  const quantity = amount(input.quantity, "the quantity", { required: true, min: 0 })!;
  const estimatedCost = amount(input.estimatedCost, "the cost", { min: 0 });
  await db.insert(wasteEntries).values({ ...v, quantity, estimatedCost, organizationId: ctx.organizationId, locationId: ctx.locationId, loggedBy: ctx.userId });
}

export async function deleteWaste(db: DbOrTx, ctx: LocationContext, id: string) {
  requirePermission(ctx, "ops:manage");
  await owned(db, wasteEntries, id, ctx, "Waste entry");
  await db.delete(wasteEntries).where(eq(wasteEntries.id, id));
}

export async function wasteBetween(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(wasteEntries)
    .where(and(eq(wasteEntries.locationId, ctx.locationId), gte(wasteEntries.businessDate, from), lte(wasteEntries.businessDate, to)))
    .orderBy(desc(wasteEntries.businessDate), desc(wasteEntries.createdAt));
}

/** Previously wasted item names with their last unit, for quick entry. */
export async function wasteItemSuggestions(db: DbOrTx, ctx: LocationContext) {
  const rows = await db.execute<{ item: string; unit: string }>(sql`
    select distinct on (lower(item)) item, unit from waste_entries
    where location_id = ${ctx.locationId} order by lower(item), created_at desc limit 200`);
  return rows.rows;
}

// ---------------------------------------------------------------------------
// Employee requests
// ---------------------------------------------------------------------------

const REQUEST_KINDS = ["time_off", "shift_swap", "availability", "other"] as const;

export async function submitRequest(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown>) {
  requirePermission(ctx, "kitchen:requests");
  const optTime = z.preprocess((x) => (x === "" || x === undefined ? null : x), TIME.nullable());
  const v = parse(
    z.object({
      employeeName: z.string().trim().min(1, "Enter a name").max(80),
      kind: z.enum(REQUEST_KINDS),
      startDate: optDate,
      endDate: optDate,
      fromTime: optTime,
      toTime: optTime,
      shiftId: z.preprocess((x) => (x === "" || x === undefined ? null : x), z.string().uuid().nullable()),
      coverName: optText(80),
      details: optText(1000),
    }),
    input,
  );
  if (v.kind === "time_off" && !v.startDate) throw new AppError("bad_request", "Time off needs a start date.");
  const endDate = v.endDate ?? v.startDate;
  if (v.startDate && endDate && endDate < v.startDate) throw new AppError("bad_request", "The end date is before the start date.");
  if (!!v.fromTime !== !!v.toTime) throw new AppError("bad_request", "Give both a from and a to time, or leave both blank for the whole day.");
  if (v.fromTime && endDate !== v.startDate) throw new AppError("bad_request", "Part-day time off is for one day. Use whole days for longer.");
  let shift: typeof scheduleShifts.$inferSelect | null = null;
  if (v.kind === "shift_swap" && v.shiftId) shift = await owned(db, scheduleShifts, v.shiftId, ctx, "Shift");
  if (v.kind !== "time_off" && !shift && !v.details) throw new AppError("bad_request", "Add a few words about the request.");
  if (v.kind === "time_off" && !can(ctx, "ops:manage")) {
    const blocked = await db.execute<{ note_date: string; title: string }>(sql`
      select note_date::text, title from schedule_day_notes
      where location_id = ${ctx.locationId} and kind = 'blackout' and note_date between ${v.startDate} and ${endDate}
      order by note_date limit 1`);
    const b = blocked.rows[0];
    if (b) throw new AppError("bad_request", `${b.note_date} is blocked for time off (${b.title}). Talk to a manager.`);
  }
  const staffMemberId = await rosterId(db, ctx, v.employeeName);
  await db.insert(employeeRequests).values({
    ...v,
    startDate: shift ? shift.shiftDate : v.startDate,
    endDate: shift ? shift.shiftDate : endDate,
    fromTime: v.kind === "time_off" ? v.fromTime : null,
    toTime: v.kind === "time_off" ? v.toTime : null,
    staffMemberId,
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    submittedBy: ctx.userId,
  });
}

/**
 * Approve or deny. Approving a shift swap hands the shift to the cover (or makes it an open
 * shift when nobody is named); approving a pick-up of an open shift gives it to the asker.
 */
export async function decideRequest(db: DbOrTx, ctx: LocationContext, id: string, decision: "approved" | "denied", response: string | null) {
  requirePermission(ctx, "ops:manage");
  const row = await owned(db, employeeRequests, id, ctx, "Request");
  if (row.status !== "pending") throw new AppError("invalid_state", "This request was already answered.");
  if (decision === "approved" && row.kind === "shift_swap" && row.shiftId) {
    const [shift] = await db.select().from(scheduleShifts).where(and(eq(scheduleShifts.id, row.shiftId), eq(scheduleShifts.locationId, ctx.locationId)));
    if (!shift) throw new AppError("invalid_state", "That shift was deleted. Deny the request instead.");
    const to = row.coverName?.trim() || null;
    await db
      .update(scheduleShifts)
      .set({ employeeName: to, staffMemberId: to ? await rosterId(db, ctx, to) : null, updatedAt: new Date() })
      .where(eq(scheduleShifts.id, shift.id));
    await db.execute(sql`
      insert into schedule_weeks (organization_id, location_id, week_start, changed_at)
      select ${ctx.organizationId}, ${ctx.locationId}, week_start, now() from schedule_weeks
      where location_id = ${ctx.locationId} and week_start <= ${shift.shiftDate} and week_start > ${shift.shiftDate}::date - 7
      on conflict (location_id, week_start) do update set changed_at = now()`);
  }
  await db
    .update(employeeRequests)
    .set({ status: decision, response: response?.trim() || null, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() })
    .where(eq(employeeRequests.id, id));
  await audit(db, ctx, `employee_request.${decision}`, "employee_request", id);
}

/** The person who submitted a pending request can take it back. */
export async function withdrawRequest(db: DbOrTx, ctx: LocationContext, id: string) {
  requirePermission(ctx, "kitchen:requests");
  const row = await owned(db, employeeRequests, id, ctx, "Request");
  if (row.status !== "pending") throw new AppError("invalid_state", "Only pending requests can be withdrawn.");
  if (row.submittedBy !== ctx.userId) requirePermission(ctx, "ops:manage");
  await db.update(employeeRequests).set({ status: "withdrawn", updatedAt: new Date() }).where(eq(employeeRequests.id, id));
}

export async function listRequests(db: DbOrTx, ctx: LocationContext) {
  return db
    .select()
    .from(employeeRequests)
    .where(eq(employeeRequests.locationId, ctx.locationId))
    .orderBy(sql`${employeeRequests.status} = 'pending' desc`, desc(employeeRequests.createdAt))
    .limit(200);
}

/** Approved time off that overlaps [from, to], to flag on the schedule. */
export async function approvedTimeOff(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(employeeRequests)
    .where(
      and(
        eq(employeeRequests.locationId, ctx.locationId),
        eq(employeeRequests.kind, "time_off"),
        eq(employeeRequests.status, "approved"),
        lte(employeeRequests.startDate, to),
        gte(employeeRequests.endDate, from),
      ),
    );
}

// ---------------------------------------------------------------------------
// Prep chart
// ---------------------------------------------------------------------------

export async function listPrepItems(db: DbOrTx, ctx: LocationContext, includeInactive = false) {
  const rows = await db
    .select()
    .from(prepItems)
    .where(eq(prepItems.locationId, ctx.locationId))
    .orderBy(asc(prepItems.station), asc(prepItems.sortOrder), asc(prepItems.name));
  return includeInactive ? rows : rows.filter((r) => r.active);
}

/**
 * Parse what a prep item is estimated from: "i:<id>" (ingredient), "r:<id>" (prep recipe),
 * "m:<id>" (menu item) or blank for fixed pars, plus how much of it one prep unit holds.
 */
async function prepSource(db: DbOrTx, ctx: LocationContext, raw: unknown, perUnitQty: unknown, perUnitUnit: unknown, prepUnit: string) {
  const none = { ingredientId: null, recipeId: null, menuItemId: null, perUnitQuantity: null, perUnitUnit: null };
  if (raw === undefined || raw === null || raw === "") return none;
  const m = typeof raw === "string" ? /^([irm]):([0-9a-f-]{36})$/i.exec(raw) : null;
  if (!m) throw new AppError("bad_request", "Pick what this item is estimated from.");
  const [, kind, sourceId] = m;
  const table = kind === "i" ? ingredients : kind === "r" ? recipes : menuItems;
  const [found] = await db.select({ id: table.id }).from(table).where(and(eq(table.id, sourceId), eq(table.organizationId, ctx.organizationId)));
  if (!found) throw new AppError("not_found", "That ingredient, recipe or menu item was not found.");
  const qty = amount(perUnitQty, "the amount in one prep unit", { min: 0 });
  if (qty !== null && Number(qty) <= 0) throw new AppError("bad_request", "The amount in one prep unit must be more than zero.");
  const unit = typeof perUnitUnit === "string" && perUnitUnit.trim() && kind !== "m" ? perUnitUnit.trim().slice(0, 30) : null;
  const values = {
    ...none,
    ingredientId: kind === "i" ? sourceId : null,
    recipeId: kind === "r" ? sourceId : null,
    menuItemId: kind === "m" ? sourceId : null,
    perUnitQuantity: qty,
    perUnitUnit: unit,
  };
  const book = await loadRecipeBook(db, ctx);
  const { today } = await locationToday(db, ctx);
  const conv = sourceConversion({ ...values, unit: prepUnit }, book, today);
  if (conv && !conv.ok) throw new AppError("bad_request", conv.error);
  return values;
}

export async function savePrepItem(
  db: DbOrTx,
  ctx: LocationContext,
  id: string | null,
  input: Record<string, unknown> & { pars: unknown[]; source?: unknown; perUnitQuantity?: unknown; perUnitUnit?: unknown },
) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      name: z.string().trim().min(1, "Enter a name").max(80),
      unit: z.string().trim().min(1, "Enter a unit").max(30),
      station: optText(40),
      shelfLifeDays: z.preprocess((x) => (x === "" || x === null ? null : x), z.coerce.number().int().min(0).max(365).nullable()),
      active: z.boolean(),
    }),
    input,
  );
  if (input.pars.length !== 7) throw new AppError("bad_request", "Enter a par for each day.");
  const first = amount(input.pars[0], "Sunday's par", { min: 0 }) ?? "0";
  // A blank day uses the day before it, so entering only Sunday sets every day.
  const pars: string[] = [];
  input.pars.forEach((p, i) => pars.push(amount(p, "the par", { min: 0 }) ?? (i === 0 ? first : pars[i - 1])));
  const source = await prepSource(db, ctx, input.source, input.perUnitQuantity, input.perUnitUnit, v.unit);
  if (id) {
    await owned(db, prepItems, id, ctx, "Prep item");
    await db.update(prepItems).set({ ...v, ...source, pars, updatedAt: new Date() }).where(eq(prepItems.id, id));
    return id;
  }
  const [row] = await db
    .insert(prepItems)
    .values({ ...v, ...source, pars, organizationId: ctx.organizationId, locationId: ctx.locationId, sortOrder: 0 })
    .returning({ id: prepItems.id });
  return row.id;
}

/**
 * Estimates for linked prep items prepped on `date`, from per-day item sales of the
 * past six weeks. Items that are not linked get no entry.
 */
export async function prepEstimates(db: DbOrTx, ctx: LocationContext, date: string, items: (typeof prepItems.$inferSelect)[], settings: CoverSettings) {
  const out = new Map<string, PrepEstimate>();
  const linked = items.filter((i) => i.ingredientId || i.recipeId || i.menuItemId);
  if (!linked.length) return out;
  const [{ usage, book }, days] = await Promise.all([salesNodeUsage(db, ctx, addDays(date, -7 * HISTORY_WEEKS), addDays(date, -1)), prepDaysFor(db, ctx, date)]);
  for (const item of linked) out.set(item.id, estimatePrep(sourceConversion(item, book, date), date, usage, settings, days));
  return out;
}

/**
 * The prep chart for a date: every active item with the amount to have ready and any saved
 * progress. Linked items with sales history use the estimate; the rest use that weekday's par.
 * Past days keep the amount saved with them. A day the store is closed needs nothing.
 */
export async function prepChart(db: DbOrTx, ctx: LocationContext, date: string) {
  const items = await listPrepItems(db, ctx);
  const entries = items.length
    ? await db
        .select()
        .from(prepEntries)
        .where(and(eq(prepEntries.locationId, ctx.locationId), eq(prepEntries.businessDate, date), inArray(prepEntries.prepItemId, items.map((i) => i.id))))
    : [];
  const { today } = await locationToday(db, ctx);
  const { prep } = await getKitchenSettings(db, ctx);
  const estimates = date >= today ? await prepEstimates(db, ctx, date, items, prep) : new Map<string, PrepEstimate>();
  const closed = date >= today && (await closedDays(db, ctx, date, date)).has(date);
  const dow = dayOfWeek(date);
  return items.map((item) => {
    const e = entries.find((x) => x.prepItemId === item.id);
    const estimate = estimates.get(item.id) ?? null;
    const par = estimate?.need ? estimate.need.toFixed(6) : (e?.par ?? (closed ? "0" : item.pars[dow]));
    return {
      item,
      par,
      parSource: (estimate?.need ? "estimate" : e ? "saved" : "par") as "estimate" | "saved" | "par",
      estimate,
      onHand: e?.onHand ?? null,
      prepped: e?.prepped ?? null,
      done: e?.done ?? false,
      initials: e?.initials ?? null,
    };
  });
}

/** Save how prep estimates are worked out for this location. */
export async function savePrepSettings(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown>) {
  const v = parse(
    z.object({
      countAt: z.enum(["open", "after_lunch", "close"]),
      coverUntil: TIME,
      coverShare: z.coerce.number({ message: "Enter a percent" }).int("Use a whole percent").min(0).max(100),
      cushionPct: z.coerce.number({ message: "Enter a percent" }).int("Use a whole percent").min(0).max(100),
    }),
    input,
  );
  await upsertKitchenSettings(db, ctx, { prepCountAt: v.countAt, prepCoverUntil: v.coverUntil, prepCoverShare: v.coverShare, prepCushionPct: v.cushionPct });
}

export interface PrepLineInput {
  prepItemId: string;
  onHand: string;
  prepped: string;
  done: boolean;
}

export async function savePrepChart(db: DbOrTx, ctx: LocationContext, date: string, lines: PrepLineInput[], initials: string | null) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, date);
  const chart = await prepChart(db, ctx, date);
  for (const l of lines) {
    const row = chart.find((c) => c.item.id === l.prepItemId);
    if (!row) throw new AppError("not_found", "Prep item not found.");
    const onHand = amount(l.onHand, `on hand for ${row.item.name}`, { min: 0 });
    const prepped = amount(l.prepped, `prepped for ${row.item.name}`, { min: 0 });
    const changed = onHand !== row.onHand || prepped !== row.prepped || l.done !== row.done;
    if (!changed) continue;
    const values = { par: row.par, onHand, prepped, done: l.done, initials: l.done ? initials?.trim().slice(0, 8) || row.initials : row.initials, updatedBy: ctx.userId, updatedAt: new Date() };
    await db
      .insert(prepEntries)
      .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, prepItemId: row.item.id, businessDate: date, ...values })
      .onConflictDoUpdate({ target: [prepEntries.prepItemId, prepEntries.businessDate], set: values });
  }
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

const BUDGET_CATEGORIES = ["repair", "replacement", "upgrade", "remodel", "new_equipment", "uniforms_supplies", "other"] as const;

export async function listBudgetItems(db: DbOrTx, ctx: LocationContext) {
  return db
    .select()
    .from(budgetItems)
    .where(eq(budgetItems.locationId, ctx.locationId))
    .orderBy(
      sql`case ${budgetItems.status} when 'approved' then 0 when 'planned' then 1 when 'purchased' then 2 else 3 end`,
      sql`case ${budgetItems.priority} when 'urgent' then 0 when 'soon' then 1 else 2 end`,
      asc(budgetItems.targetDate),
      desc(budgetItems.purchasedOn),
    );
}

export async function saveBudgetItem(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      title: z.string().trim().min(1, "Enter what it is").max(120),
      category: z.enum(BUDGET_CATEGORIES),
      priority: z.enum(["urgent", "soon", "later"]),
      status: z.enum(["planned", "approved", "purchased", "cancelled"]),
      targetDate: optDate,
      purchasedOn: optDate,
      vendor: optText(80),
      notes: optText(1000),
    }),
    input,
  );
  const values = {
    ...v,
    estimatedCost: amount(input.estimatedCost, "the estimate", { min: 0 }),
    actualCost: amount(input.actualCost, "the actual cost", { min: 0 }),
  };
  if (values.status === "purchased" && !values.purchasedOn) {
    values.purchasedOn = (await locationToday(db, ctx)).today;
  }
  if (id) {
    await owned(db, budgetItems, id, ctx, "Budget item");
    await db.update(budgetItems).set({ ...values, updatedAt: new Date() }).where(eq(budgetItems.id, id));
    return id;
  }
  const [row] = await db
    .insert(budgetItems)
    .values({ ...values, organizationId: ctx.organizationId, locationId: ctx.locationId, createdBy: ctx.userId })
    .returning({ id: budgetItems.id });
  return row.id;
}

export async function deleteBudgetItem(db: DbOrTx, ctx: LocationContext, id: string) {
  requirePermission(ctx, "ops:manage");
  await owned(db, budgetItems, id, ctx, "Budget item");
  await db.delete(budgetItems).where(eq(budgetItems.id, id));
}

/**
 * Equipment and "other" spend from approved invoices and receipts this year, by vendor.
 * This is where one-off buys (a new slicer, staff t-shirts) show up when the receipt is
 * uploaded on Invoices and its lines are set to those categories.
 */
export async function nonFoodSpendYtd(db: DbOrTx, ctx: LocationContext, today: string) {
  const from = `${today.slice(0, 4)}-01-01`;
  const rows = await db
    .select({
      category: purchasePostings.category,
      vendor: vendors.name,
      amount: sql<string>`sum(${purchasePostings.amount})::text`,
    })
    .from(purchasePostings)
    .leftJoin(vendors, eq(vendors.id, purchasePostings.vendorId))
    .where(
      and(
        eq(purchasePostings.locationId, ctx.locationId),
        inArray(purchasePostings.category, ["equipment", "other"]),
        gte(purchasePostings.businessDate, from),
        lte(purchasePostings.businessDate, today),
      ),
    )
    .groupBy(purchasePostings.category, vendors.name)
    .orderBy(desc(sql`sum(${purchasePostings.amount})`));
  return rows.filter((r) => Number(r.amount) !== 0);
}

/** What a manager can link a prep item to: ingredients, prep recipes and menu items, by name. */
export async function prepSourceOptions(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "ops:manage");
  const org = ctx.organizationId;
  const [ings, recs, items] = await Promise.all([
    db.select({ id: ingredients.id, name: ingredients.name, baseUnit: ingredients.baseUnit }).from(ingredients).where(and(eq(ingredients.organizationId, org), eq(ingredients.active, true))).orderBy(asc(ingredients.name)),
    db.select({ id: recipes.id, name: recipes.name }).from(recipes).where(and(eq(recipes.organizationId, org), eq(recipes.active, true), eq(recipes.kind, "prep"))).orderBy(asc(recipes.name)),
    db.select({ id: menuItems.id, name: menuItems.name }).from(menuItems).where(and(eq(menuItems.organizationId, org), eq(menuItems.active, true))).orderBy(asc(menuItems.name)),
  ]);
  return {
    ingredients: ings.map((i) => ({ value: `i:${i.id}`, label: i.name, unit: i.baseUnit as string })),
    recipes: recs.map((r) => ({ value: `r:${r.id}`, label: r.name, unit: "" })),
    menuItems: items.map((m) => ({ value: `m:${m.id}`, label: m.name, unit: "sold" })),
  };
}
