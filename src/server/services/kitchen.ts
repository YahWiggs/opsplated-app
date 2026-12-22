import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "@/db/client";
import {
  budgetItems,
  checklistCompletions,
  checklists,
  checklistTasks,
  employeeRequests,
  endOfDayReports,
  managerLogEntries,
  orderGuideEntries,
  orderGuideItems,
  salesEstimates,
  salesPeriods,
  scheduleShifts,
  staffAvailability,
  tempSignoffs,
  thermometerCalibrations,
  wasteEntries,
} from "@/db/schema";
import { localDateTime } from "@/domain/calendar";
import { D, sum, ZERO } from "@/domain/money";
import { POSITIONS, positionLabel, SHIFTS, shiftLabel, STARTER_CHECKLISTS } from "@/domain/checklistTemplates";
import { calibrationPassed, clockLabel, forecastSales, KITCHEN_FEATURES, minutes, missedChecks, onRound, orderNeeded, parseCheckpointLine, shiftHours } from "@/domain/ops";

const SHIFT_KEYS = SHIFTS.map((s) => s.key) as [string, ...string[]];
const POSITION_KEYS = POSITIONS.map((p) => p.key) as [string, ...string[]];
import { addDays } from "@/domain/sales/sales";
import { closedDays } from "./closures";
import { LocationContext, Permission, can, requirePermission } from "../access";
import { AppError } from "../errors";
import { onlyAssigned } from "./checklistAssignments";
import {
  DATE,
  TIME,
  amount,
  getKitchenSettings,
  listCheckpoints,
  locationToday,
  optText,
  owned,
  parse,
  readingsForDate,
  rosterId,
  upsertKitchenSettings,
} from "./ops";
import { prepSheetProgress } from "./prepSheets";

/**
 * The optional kitchen extras: temp log sign-off and thermometer calibration, employee
 * availability, the order guide, sales forecast, checklists, the manager log book, the
 * end-of-day report, kitchen alerts and the settings that hide what a store doesn't use.
 */

const initialsOf = (raw: string | null | undefined, required = true, max = 8) => {
  const v = raw?.trim().slice(0, max) || null;
  if (required && !v) throw new AppError("bad_request", max > 8 ? "Enter your name or initials." : "Enter your initials.");
  return v;
};

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const FEATURE_KEYS = new Set<string>(KITCHEN_FEATURES.map((f) => f.key));

export async function saveHiddenFeatures(db: DbOrTx, ctx: LocationContext, shown: string[]) {
  const hidden = KITCHEN_FEATURES.map((f) => f.key).filter((k) => !shown.includes(k));
  await upsertKitchenSettings(db, ctx, { hiddenFeatures: hidden.filter((k) => FEATURE_KEYS.has(k)) });
}

export async function saveMutedAlerts(db: DbOrTx, ctx: LocationContext, kinds: string[], on: string[]) {
  await upsertKitchenSettings(db, ctx, { mutedAlerts: kinds.filter((k) => !on.includes(k)) });
}

// ---------------------------------------------------------------------------
// Temp log sign-off and thermometer calibration
// ---------------------------------------------------------------------------

export async function tempSignoff(db: DbOrTx, ctx: LocationContext, date: string) {
  const [row] = await db.select().from(tempSignoffs).where(and(eq(tempSignoffs.locationId, ctx.locationId), eq(tempSignoffs.businessDate, date)));
  return row ?? null;
}

/** A manager signs off a day's temp log after reviewing it. Signing again replaces the note. */
export async function signTempLog(db: DbOrTx, ctx: LocationContext, date: string, initials: string, note: string | null) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, date);
  const { today } = await locationToday(db, ctx);
  if (date > today) throw new AppError("bad_request", "That date is in the future.");
  const values = { initials: initialsOf(initials)!, note: note?.trim().slice(0, 500) || null, signedBy: ctx.userId };
  await db
    .insert(tempSignoffs)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, businessDate: date, ...values })
    .onConflictDoUpdate({ target: [tempSignoffs.locationId, tempSignoffs.businessDate], set: { ...values, createdAt: new Date() } });
}

export async function logCalibration(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown>) {
  requirePermission(ctx, "kitchen:temps");
  const v = parse(z.object({ thermometer: z.string().trim().min(1, "Name the thermometer").max(60), method: z.enum(["ice", "boiling"]), correctiveAction: optText(300) }), input);
  const reading = amount(input.readingF, "the reading", { required: true })!;
  const passed = calibrationPassed(v.method, reading);
  if (!passed && !v.correctiveAction) throw new AppError("bad_request", "That thermometer is off by more than 2°F. Say what you did (recalibrated, replaced it…).");
  const { today } = await locationToday(db, ctx);
  await db.insert(thermometerCalibrations).values({
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    businessDate: today,
    thermometer: v.thermometer,
    method: v.method,
    readingF: reading,
    passed,
    correctiveAction: v.correctiveAction ?? null,
    initials: initialsOf(input.initials as string)!,
    loggedBy: ctx.userId,
  });
  return passed;
}

export async function recentCalibrations(db: DbOrTx, ctx: LocationContext, from: string) {
  return db
    .select()
    .from(thermometerCalibrations)
    .where(and(eq(thermometerCalibrations.locationId, ctx.locationId), gte(thermometerCalibrations.businessDate, from)))
    .orderBy(desc(thermometerCalibrations.createdAt))
    .limit(50);
}

// ---------------------------------------------------------------------------
// Employee availability
// ---------------------------------------------------------------------------

export interface AvailabilityDayInput {
  weekday: number;
  mode: "any" | "off" | "times";
  fromTime?: string;
  toTime?: string;
}

export async function listAvailability(db: DbOrTx, ctx: LocationContext) {
  return db
    .select()
    .from(staffAvailability)
    .where(eq(staffAvailability.locationId, ctx.locationId))
    .orderBy(asc(staffAvailability.employeeName), asc(staffAvailability.weekday));
}

/** Replace one person's weekly availability. Anyone who logs can enter it, like a request. */
export async function saveAvailability(db: DbOrTx, ctx: LocationContext, employeeName: string, days: AvailabilityDayInput[]) {
  requirePermission(ctx, "kitchen:schedule");
  const name = parse(z.string().trim().min(1, "Enter a name").max(80), employeeName);
  if (days.length !== 7) throw new AppError("bad_request", "Fill in all seven days.");
  const staffMemberId = await rosterId(db, ctx, name);
  const rows = days.map((d) => {
    if (!Number.isInteger(d.weekday) || d.weekday < 0 || d.weekday > 6) throw new AppError("bad_request", "Bad weekday.");
    let fromTime: string | null = null;
    let toTime: string | null = null;
    if (d.mode === "times") {
      fromTime = d.fromTime ? parse(TIME, d.fromTime) : null;
      toTime = d.toTime ? parse(TIME, d.toTime) : null;
      if (!fromTime && !toTime) throw new AppError("bad_request", "Give a from or to time, or pick Any time.");
    }
    return {
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      employeeName: name,
      staffMemberId,
      weekday: d.weekday,
      unavailable: d.mode === "off",
      fromTime,
      toTime,
      updatedBy: ctx.userId,
    };
  });
  await db.delete(staffAvailability).where(and(eq(staffAvailability.locationId, ctx.locationId), sql`lower(${staffAvailability.employeeName}) = lower(${name})`));
  await db.insert(staffAvailability).values(rows);
}

export async function deleteAvailability(db: DbOrTx, ctx: LocationContext, employeeName: string) {
  requirePermission(ctx, "ops:manage");
  await db.delete(staffAvailability).where(and(eq(staffAvailability.locationId, ctx.locationId), eq(staffAvailability.employeeName, employeeName)));
}

// ---------------------------------------------------------------------------
// Order guide
// ---------------------------------------------------------------------------

export async function listOrderItems(db: DbOrTx, ctx: LocationContext, includeInactive = false) {
  const rows = await db
    .select()
    .from(orderGuideItems)
    .where(eq(orderGuideItems.locationId, ctx.locationId))
    .orderBy(sql`coalesce(${orderGuideItems.vendor}, '') = ''`, asc(orderGuideItems.vendor), asc(orderGuideItems.sortOrder), asc(orderGuideItems.name));
  return includeInactive ? rows : rows.filter((r) => r.active);
}

export async function saveOrderItem(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      name: z.string().trim().min(1, "Enter a name").max(100),
      vendor: optText(80),
      unit: z.string().trim().min(1, "Enter a unit").max(30),
      storageArea: optText(40),
      active: z.boolean(),
    }),
    input,
  );
  const values = { ...v, vendor: v.vendor ?? null, storageArea: v.storageArea ?? null, par: amount(input.par, "the par", { required: true, min: 0 })! };
  if (id) {
    await owned(db, orderGuideItems, id, ctx, "Order item");
    await db.update(orderGuideItems).set({ ...values, updatedAt: new Date() }).where(eq(orderGuideItems.id, id));
    return id;
  }
  const [row] = await db
    .insert(orderGuideItems)
    .values({ ...values, organizationId: ctx.organizationId, locationId: ctx.locationId })
    .returning({ id: orderGuideItems.id });
  return row.id;
}

/** The order sheet for a date: each item with its par, what was counted and what to order. */
export async function orderSheet(db: DbOrTx, ctx: LocationContext, date: string) {
  const items = await listOrderItems(db, ctx);
  const entries = items.length
    ? await db
        .select()
        .from(orderGuideEntries)
        .where(and(eq(orderGuideEntries.locationId, ctx.locationId), eq(orderGuideEntries.businessDate, date), inArray(orderGuideEntries.itemId, items.map((i) => i.id))))
    : [];
  return items.map((item) => {
    const e = entries.find((x) => x.itemId === item.id);
    const par = e?.par ?? item.par;
    const onHand = e?.onHand ?? null;
    return { item, par, onHand, orderQty: e?.orderQty ?? null, suggested: onHand === null ? null : orderNeeded(par, onHand).toString() };
  });
}

export interface OrderLineInput {
  itemId: string;
  onHand: string;
  orderQty: string;
}

export async function saveOrderSheet(db: DbOrTx, ctx: LocationContext, date: string, lines: OrderLineInput[]) {
  requirePermission(ctx, "kitchen:orders");
  parse(DATE, date);
  const sheet = await orderSheet(db, ctx, date);
  let saved = 0;
  for (const l of lines) {
    const row = sheet.find((s) => s.item.id === l.itemId);
    if (!row) throw new AppError("not_found", "Order item not found.");
    const onHand = amount(l.onHand, `on hand for ${row.item.name}`, { min: 0 });
    // A blank order uses the suggestion once there is a count.
    const orderQty = amount(l.orderQty, `order for ${row.item.name}`, { min: 0 }) ?? (onHand === null ? null : orderNeeded(row.par, onHand).toString());
    if (onHand === row.onHand && orderQty === row.orderQty) continue;
    const values = { onHand, orderQty, updatedBy: ctx.userId, updatedAt: new Date() };
    await db
      .insert(orderGuideEntries)
      .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, itemId: row.item.id, businessDate: date, par: row.par, ...values })
      .onConflictDoUpdate({ target: [orderGuideEntries.itemId, orderGuideEntries.businessDate], set: values });
    saved++;
  }
  return saved;
}

// ---------------------------------------------------------------------------
// Sales forecast
// ---------------------------------------------------------------------------

/** Net sales per day from approved daily sales periods in [from, to]. */
export async function dailySales(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  const rows = await db
    .select({ date: salesPeriods.startDate, netSales: salesPeriods.netSales })
    .from(salesPeriods)
    .where(
      and(
        eq(salesPeriods.locationId, ctx.locationId),
        eq(salesPeriods.active, true),
        eq(salesPeriods.granularity, "daily"),
        sql`${salesPeriods.startDate} = ${salesPeriods.endDate}`,
        gte(salesPeriods.startDate, from),
        lte(salesPeriods.startDate, to),
      ),
    );
  return rows.filter((r): r is { date: string; netSales: string } => r.netSales !== null);
}

/** Forecast for `days` days from `start`, from the last eight weeks of daily sales. Closed days are $0. */
export async function salesForecast(db: DbOrTx, ctx: LocationContext, start: string, days = 7) {
  const end = addDays(start, days - 1);
  const [allHistory, estimates, closed] = await Promise.all([
    dailySales(db, ctx, addDays(start, -56), end),
    db
      .select({ date: salesEstimates.estimateDate, amount: salesEstimates.amount })
      .from(salesEstimates)
      .where(and(eq(salesEstimates.locationId, ctx.locationId), gte(salesEstimates.estimateDate, start), lte(salesEstimates.estimateDate, end))),
    closedDays(db, ctx, addDays(start, -56), end),
  ]);
  // A day with sales was open, whatever the settings say now.
  for (const h of allHistory) if (D(h.netSales).gt(0)) closed.delete(h.date);
  // A closed day uploaded as $0 would drag down the average for that weekday.
  const history = allHistory.filter((h) => !(closed.has(h.date) && D(h.netSales).isZero()));
  const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
  return forecastSales(history.filter((h) => h.date < start), dates).map((f) => {
    const set = estimates.find((e) => e.date === f.date);
    const computed = closed.has(f.date) ? ZERO : f.forecast;
    return {
      ...f,
      /** The manager's own estimate when they set one, otherwise $0 when closed, or the average of past weeks. */
      forecast: set ? D(set.amount) : computed,
      /** What it is before any manager estimate. */
      computed,
      /** Why the store is closed that day ("Christmas Day"), or null when it's open. */
      closed: closed.get(f.date) ?? null,
      managerSet: !!set,
      actual: allHistory.find((h) => h.date === f.date)?.netSales ?? null,
      lastWeek: history.find((h) => h.date === addDays(f.date, -7))?.netSales ?? null,
    };
  });
}

/** Set a manager's own sales estimate for a day, or clear it with null to go back to the forecast. */
export async function setSalesEstimate(db: DbOrTx, ctx: LocationContext, date: string, amount: string | null) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
      amount: z.preprocess(
        (x) => (typeof x === "string" ? x.replace(/[$,\s]/g, "") : x),
        z.union([z.literal("").transform(() => null), z.null(), z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter a dollar amount like 3900 or 0")]),
      ),
    }),
    { date, amount },
  );
  if (v.amount === null) {
    await db.delete(salesEstimates).where(and(eq(salesEstimates.locationId, ctx.locationId), eq(salesEstimates.estimateDate, v.date)));
    return;
  }
  await db
    .insert(salesEstimates)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, estimateDate: v.date, amount: v.amount, updatedBy: ctx.userId })
    .onConflictDoUpdate({ target: [salesEstimates.locationId, salesEstimates.estimateDate], set: { amount: v.amount, updatedBy: ctx.userId, updatedAt: new Date() } });
}

// ---------------------------------------------------------------------------
// Checklists
// ---------------------------------------------------------------------------

export async function saveChecklist(db: DbOrTx, ctx: LocationContext, id: string | null, input: Record<string, unknown>) {
  requirePermission(ctx, "ops:manage");
  const v = parse(
    z.object({
      name: z.string().trim().min(1, "Name the checklist").max(60),
      shift: z.preprocess((x) => (x === "" || x === undefined ? null : x), z.enum(SHIFT_KEYS).nullable()),
      position: z.preprocess((x) => (x === "" || x === undefined ? null : x), z.enum(POSITION_KEYS).nullable()),
      dueTime: z.preprocess((x) => (x === "" || x === undefined ? null : x), TIME.nullable()),
      active: z.boolean(),
    }),
    input,
  );
  if (id) {
    await owned(db, checklists, id, ctx, "Checklist");
    await db.update(checklists).set(v).where(eq(checklists.id, id));
    return id;
  }
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${checklists.sortOrder}) + 1, 0)::int` }).from(checklists).where(eq(checklists.locationId, ctx.locationId));
  const [row] = await db.insert(checklists).values({ ...v, organizationId: ctx.organizationId, locationId: ctx.locationId, sortOrder: n }).returning({ id: checklists.id });
  const tasks = typeof input.tasks === "string" ? input.tasks : "";
  if (tasks.trim()) await addChecklistTasks(db, ctx, row.id, tasks);
  return row.id;
}

/** Add tasks to a checklist, one per line, at the end. */
export async function addChecklistTasks(db: DbOrTx, ctx: LocationContext, checklistId: string, text: string) {
  requirePermission(ctx, "ops:manage");
  await owned(db, checklists, checklistId, ctx, "Checklist");
  const lines = text
    .split(/\r?\n/)
    .map((l) => parseCheckpointLine(l.replace(/^[-*•\d.)\s]+/, "")))
    .filter((l): l is { station: string | null; name: string } => l !== null)
    .slice(0, 100);
  if (lines.length === 0) throw new AppError("bad_request", "Put one task per line.");
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${checklistTasks.sortOrder}) + 1, 0)::int` }).from(checklistTasks).where(eq(checklistTasks.checklistId, checklistId));
  await db.insert(checklistTasks).values(
    lines.map((l, i) => ({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      checklistId,
      section: l.station?.slice(0, 40) ?? null,
      title: l.name.slice(0, 160),
      sortOrder: n + i,
    })),
  );
  return lines.length;
}

/**
 * Add the starter cleaning and stocking checklists for every shift and position.
 * Lists whose name already exists are skipped, so loading twice adds nothing.
 */
export async function loadStarterChecklists(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "ops:manage");
  const existing = new Set(
    (await db.select({ name: checklists.name }).from(checklists).where(eq(checklists.locationId, ctx.locationId))).map((r) => r.name.toLowerCase()),
  );
  let added = 0;
  for (const t of STARTER_CHECKLISTS) {
    const name = t.position ? `${shiftLabel(t.shift)}: ${positionLabel(t.position)}` : `${shiftLabel(t.shift)} deep clean`;
    if (existing.has(name.toLowerCase())) continue;
    await saveChecklist(db, ctx, null, { name, shift: t.shift, position: t.position ?? "", dueTime: t.dueTime ?? "", active: true, tasks: t.tasks.join("\n") });
    added++;
  }
  return added;
}

/** Take a task off its checklist. Past completions stay. */
export async function removeChecklistTask(db: DbOrTx, ctx: LocationContext, taskId: string) {
  requirePermission(ctx, "ops:manage");
  await owned(db, checklistTasks, taskId, ctx, "Task");
  await db.update(checklistTasks).set({ active: false }).where(eq(checklistTasks.id, taskId));
}

/** Every active checklist with its tasks and who finished each one on a date. */
export async function checklistDay(db: DbOrTx, ctx: LocationContext, date: string, includeInactive = false) {
  const lists = await db.select().from(checklists).where(eq(checklists.locationId, ctx.locationId)).orderBy(asc(checklists.sortOrder), asc(checklists.name));
  const visible = includeInactive ? lists : lists.filter((l) => l.active);
  if (visible.length === 0) return [];
  const tasks = await db
    .select()
    .from(checklistTasks)
    .where(and(eq(checklistTasks.locationId, ctx.locationId), eq(checklistTasks.active, true), inArray(checklistTasks.checklistId, visible.map((l) => l.id))))
    .orderBy(asc(checklistTasks.sortOrder));
  const done = tasks.length
    ? await db
        .select()
        .from(checklistCompletions)
        .where(and(eq(checklistCompletions.locationId, ctx.locationId), eq(checklistCompletions.businessDate, date), inArray(checklistCompletions.taskId, tasks.map((t) => t.id))))
    : [];
  return visible.map((list) => {
    const t = tasks.filter((x) => x.checklistId === list.id).map((task) => ({ task, done: done.find((d) => d.taskId === task.id) ?? null }));
    return { list, tasks: t, doneCount: t.filter((x) => x.done).length };
  });
}

/** Tick or untick a task for today. */
export async function setTaskDone(db: DbOrTx, ctx: LocationContext, taskId: string, done: boolean, initials: string | null) {
  requirePermission(ctx, "kitchen:checklists");
  const task = await owned(db, checklistTasks, taskId, ctx, "Task");
  if ((await onlyAssigned(db, ctx, [{ list: { id: task.checklistId } }])).length === 0) {
    throw new AppError("forbidden", "This checklist isn't assigned to you.");
  }
  const { today } = await locationToday(db, ctx);
  if (!done) {
    await db.delete(checklistCompletions).where(and(eq(checklistCompletions.taskId, taskId), eq(checklistCompletions.businessDate, today)));
    return;
  }
  await db
    .insert(checklistCompletions)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, taskId, businessDate: today, initials: initialsOf(initials, true, 30), doneBy: ctx.userId })
    .onConflictDoNothing();
}

// ---------------------------------------------------------------------------
// Manager log book
// ---------------------------------------------------------------------------

export const LOG_CATEGORIES = ["general", "food_safety", "maintenance", "staff", "guest", "delivery", "cash"] as const;

export async function addLogEntry(db: DbOrTx, ctx: LocationContext, input: Record<string, unknown>) {
  requirePermission(ctx, "kitchen:log");
  const v = parse(z.object({ category: z.enum(LOG_CATEGORIES), body: z.string().trim().min(1, "Write the note").max(2000) }), input);
  const { today } = await locationToday(db, ctx);
  await db.insert(managerLogEntries).values({
    ...v,
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    businessDate: today,
    initials: initialsOf(input.initials as string, false),
    authorId: ctx.userId,
  });
}

export async function deleteLogEntry(db: DbOrTx, ctx: LocationContext, id: string) {
  const row = await owned(db, managerLogEntries, id, ctx, "Log entry");
  if (row.authorId !== ctx.userId) requirePermission(ctx, "ops:manage");
  await db.delete(managerLogEntries).where(eq(managerLogEntries.id, id));
}

export async function logEntries(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  return db
    .select()
    .from(managerLogEntries)
    .where(and(eq(managerLogEntries.locationId, ctx.locationId), gte(managerLogEntries.businessDate, from), lte(managerLogEntries.businessDate, to)))
    .orderBy(desc(managerLogEntries.createdAt))
    .limit(300);
}

// ---------------------------------------------------------------------------
// End of day
// ---------------------------------------------------------------------------

/** Everything about one business day in one place, plus the manager's close-out. */
export async function endOfDay(db: DbOrTx, ctx: LocationContext, date: string) {
  const { checks } = await getKitchenSettings(db, ctx);
  const [sales, forecast, shifts, waste, checkpoints, readings, signoff, prep, lists, log, [report]] = await Promise.all([
    dailySales(db, ctx, date, date),
    salesForecast(db, ctx, date, 1),
    db.select().from(scheduleShifts).where(and(eq(scheduleShifts.locationId, ctx.locationId), eq(scheduleShifts.shiftDate, date))).orderBy(asc(scheduleShifts.startTime)),
    db.select().from(wasteEntries).where(and(eq(wasteEntries.locationId, ctx.locationId), eq(wasteEntries.businessDate, date))),
    listCheckpoints(db, ctx),
    readingsForDate(db, ctx, date),
    tempSignoff(db, ctx, date),
    prepSheetProgress(db, ctx, date),
    checklistDay(db, ctx, date),
    logEntries(db, ctx, date, date),
    db.select().from(endOfDayReports).where(and(eq(endOfDayReports.locationId, ctx.locationId), eq(endOfDayReports.businessDate, date))),
  ]);
  const logged = readings.map(({ r }) => ({ checkpointId: r.checkpointId, round: r.round }));
  const checksDone = checks.filter((c) => {
    const items = checkpoints.filter((i) => onRound(i, c.round));
    return items.length > 0 && items.every((i) => logged.some((l) => l.round === c.round && l.checkpointId === i.id));
  }).length;
  return {
    netSales: sales[0]?.netSales ?? null,
    forecast: forecast[0]?.forecast?.toFixed(2) ?? null,
    shifts,
    scheduledHours: sum(shifts.map((s) => shiftHours(s.startTime, s.endTime, s.breakMinutes))).toFixed(1),
    wasteCount: waste.length,
    wasteCost: sum(waste.map((w) => D(w.estimatedCost ?? 0))).toFixed(2),
    checksDone,
    checksTotal: checks.length,
    readings: readings.length,
    outOfTemp: readings.filter(({ r }) => !r.inRange).map(({ r, name }) => ({ name, tempF: r.tempF, action: r.correctiveAction })),
    signoff,
    prepDone: prep.made,
    prepTotal: prep.toMake,
    checklists: lists.map((l) => ({ name: l.list.name, done: l.doneCount, total: l.tasks.length })),
    log,
    report: report ?? null,
  };
}

export async function saveEndOfDay(db: DbOrTx, ctx: LocationContext, date: string, input: Record<string, unknown>, sign: boolean) {
  requirePermission(ctx, "ops:manage");
  parse(DATE, date);
  const { today } = await locationToday(db, ctx);
  if (date > today) throw new AppError("bad_request", "That date is in the future.");
  const values = {
    cashOverShort: amount(input.cashOverShort, "cash over/short"),
    deposit: amount(input.deposit, "the deposit", { min: 0 }),
    notes: typeof input.notes === "string" ? input.notes.trim().slice(0, 4000) || null : null,
    initials: initialsOf(input.initials as string, sign),
    ...(sign ? { signedBy: ctx.userId, signedAt: new Date() } : {}),
    updatedAt: new Date(),
  };
  await db
    .insert(endOfDayReports)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, businessDate: date, ...values })
    .onConflictDoUpdate({ target: [endOfDayReports.locationId, endOfDayReports.businessDate], set: values });
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export interface KitchenAlert {
  kind: string;
  tone: "bad" | "warn";
  text: string;
  href: string;
}

/** What needs attention right now, minus the kinds the store turned off and sections it hid. */
export async function kitchenAlerts(db: DbOrTx, ctx: LocationContext, now = new Date()): Promise<KitchenAlert[]> {
  const { loc, today } = await locationToday(db, ctx);
  const settings = await getKitchenSettings(db, ctx);
  const onForStore = (kind: string, feature: string) => !settings.muted.has(kind) && !settings.hidden.has(feature);
  const yesterday = addDays(today, -1);
  const closed = await closedDays(db, ctx, yesterday, today);
  const closedToday = closed.has(today);
  const local = localDateTime(now, loc.timezone);
  const nowMin = minutes(local.time) + (local.date === today ? 0 : 24 * 60);
  const manage = can(ctx, "ops:manage");
  const tab = (feature: string) => manage || can(ctx, `kitchen:${feature}` as Permission);
  const on = (kind: string, feature: string) => onForStore(kind, feature) && tab(feature);
  const alerts: KitchenAlert[] = [];

  if (on("temp_missed", "temps") || on("temp_out", "temps") || on("temp_signoff", "temps")) {
    const [items, readings, signedYesterday, hadYesterday] = await Promise.all([
      listCheckpoints(db, ctx),
      readingsForDate(db, ctx, today),
      tempSignoff(db, ctx, yesterday),
      readingsForDate(db, ctx, yesterday),
    ]);
    if (items.length && !closedToday && on("temp_missed", "temps")) {
      const logged = readings.map(({ r }) => ({ checkpointId: r.checkpointId, round: r.round }));
      for (const c of missedChecks(settings.checks, items, logged, nowMin, settings.lateAfterMinutes)) {
        alerts.push({ kind: "temp_missed", tone: "bad", text: `${c.label} temp check (${clockLabel(c.time)}) isn't done yet.`, href: `temps?check=${c.round}` });
      }
    }
    const out = readings.filter(({ r }) => !r.inRange).length;
    if (out && on("temp_out", "temps")) alerts.push({ kind: "temp_out", tone: "warn", text: `${out} reading${out === 1 ? " was" : "s were"} out of temp today. Corrective actions are on the log.`, href: "temps" });
    if (manage && hadYesterday.length && !signedYesterday && on("temp_signoff", "temps")) {
      alerts.push({ kind: "temp_signoff", tone: "warn", text: "Yesterday's temp log needs a manager sign-off.", href: `temps?date=${yesterday}` });
    }
  }

  if (on("calibration", "temps")) {
    const [items, cals] = await Promise.all([listCheckpoints(db, ctx), recentCalibrations(db, ctx, addDays(today, -6))]);
    if (items.length && cals.length === 0) alerts.push({ kind: "calibration", tone: "warn", text: "No thermometer calibration logged in the last 7 days.", href: "temps#calibration" });
  }

  if (!closedToday && on("checklist", "checklists")) {
    for (const l of await onlyAssigned(db, ctx, await checklistDay(db, ctx, today))) {
      if (l.list.dueTime && l.tasks.length && l.doneCount < l.tasks.length && minutes(l.list.dueTime) <= nowMin) {
        alerts.push({ kind: "checklist", tone: "warn", text: `${l.list.name} checklist: ${l.tasks.length - l.doneCount} task${l.tasks.length - l.doneCount === 1 ? "" : "s"} left (due ${clockLabel(l.list.dueTime)}).`, href: "checklists" });
      }
    }
  }

  if (!closedToday && on("prep", "prep")) {
    const prep = await prepSheetProgress(db, ctx, today);
    const left = prep.toMake - prep.made;
    if (prep.created && !prep.counted && nowMin >= 11 * 60) alerts.push({ kind: "prep", tone: "warn", text: "Today's prep sheet hasn't been counted yet.", href: "prep" });
    else if (left > 0 && nowMin >= 14 * 60) alerts.push({ kind: "prep", tone: "warn", text: `${left} prep item${left === 1 ? "" : "s"} not marked made today.`, href: "prep" });
  }

  if (manage && on("requests", "requests")) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(employeeRequests)
      .where(and(eq(employeeRequests.locationId, ctx.locationId), eq(employeeRequests.status, "pending")));
    if (n) alerts.push({ kind: "requests", tone: "warn", text: `${n} employee request${n === 1 ? "" : "s"} waiting for an answer.`, href: "requests" });
  }

  if (on("orders", "orders")) {
    const sheet = await orderSheet(db, ctx, today);
    const short = sheet.filter((s) => s.onHand !== null && D(s.onHand).lt(s.par) && (s.orderQty === null || D(s.orderQty).isZero())).length;
    if (short) alerts.push({ kind: "orders", tone: "warn", text: `${short} item${short === 1 ? " is" : "s are"} below par with nothing ordered.`, href: "orders" });
  }

  if (manage && !closed.has(yesterday) && on("eod", "eod")) {
    const [report] = await db.select().from(endOfDayReports).where(and(eq(endOfDayReports.locationId, ctx.locationId), eq(endOfDayReports.businessDate, yesterday)));
    if (!report?.signedAt) alerts.push({ kind: "eod", tone: "warn", text: "Yesterday's end-of-day report isn't signed.", href: `eod?date=${yesterday}` });
  }

  if (manage && can(ctx, "reports:read") && on("budget", "budget")) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(budgetItems)
      .where(and(eq(budgetItems.locationId, ctx.locationId), inArray(budgetItems.status, ["planned", "approved"]), sql`${budgetItems.targetDate} < ${today}`));
    if (n) alerts.push({ kind: "budget", tone: "warn", text: `${n} budget item${n === 1 ? " is" : "s are"} past the target date.`, href: "budget" });
  }

  return alerts;
}
