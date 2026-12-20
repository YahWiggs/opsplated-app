import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { locations, organizations } from "./app";
import { user } from "./auth";

/**
 * Kitchen operations: temp logs, schedule, waste, employee requests, prep chart and
 * the equipment / upgrade budget. Every row belongs to one location. These tables are
 * day-to-day records, not ledgers, so rows can be edited or deleted by a manager.
 */

const money = (name: string) => numeric(name, { precision: 14, scale: 4 });
const qty = (name: string) => numeric(name, { precision: 16, scale: 6 });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const created = () => ts("created_at").notNull().defaultNow();
const updated = () => ts("updated_at").notNull().defaultNow();
const org = () => uuid("organization_id").notNull().references(() => organizations.id);
const loc = () => uuid("location_id").notNull().references(() => locations.id);

export const tempKindEnum = pgEnum("temp_check_kind", ["cold_hold", "freezer", "hot_hold", "cooking", "receiving", "other"]);
export const wasteReasonEnum = pgEnum("waste_reason", ["expired", "spoiled", "dropped", "overcooked", "prep_error", "customer_return", "other"]);
export const employeeRequestKindEnum = pgEnum("employee_request_kind", ["time_off", "shift_swap", "availability", "other"]);
export const employeeRequestStatusEnum = pgEnum("employee_request_status", ["pending", "approved", "denied", "withdrawn"]);
export const budgetCategoryEnum = pgEnum("budget_category", ["repair", "replacement", "upgrade", "remodel", "new_equipment", "uniforms_supplies", "other"]);
export const budgetPriorityEnum = pgEnum("budget_priority", ["urgent", "soon", "later"]);
export const budgetStatusEnum = pgEnum("budget_status", ["planned", "approved", "purchased", "cancelled"]);

// ---------------------------------------------------------------------------
// Temperature logs
// ---------------------------------------------------------------------------

/** A unit or product that gets checked: "Walk-in cooler", "Hot well", "Chicken (cook)". */
export const tempCheckpoints = pgTable(
  "temp_checkpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    name: text("name").notNull(),
    /** Where it sits on the line ("Finish table", "Pizza station"); the log is grouped by it. */
    station: text("station"),
    kind: tempKindEnum("kind").notNull(),
    /** Safe range in °F. Either bound may be open. */
    minF: numeric("min_f", { precision: 6, scale: 1 }),
    maxF: numeric("max_f", { precision: 6, scale: 1 }),
    /** Shown next to the item on the log, e.g. "Probe the center of the pan". */
    instructions: text("instructions"),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("temp_checkpoints_loc_idx").on(t.locationId)],
);

export const tempReadings = pgTable(
  "temp_readings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    checkpointId: uuid("checkpoint_id").notNull().references(() => tempCheckpoints.id),
    businessDate: date("business_date").notNull(),
    /** Which of the day's checks (1–4) this reading belongs to. Null for readings from before rounds existed. */
    round: smallint("round"),
    takenAt: ts("taken_at").notNull().defaultNow(),
    tempF: numeric("temp_f", { precision: 6, scale: 1 }).notNull(),
    /** The range in force when the reading was taken, so later edits don't rewrite history. */
    minF: numeric("min_f", { precision: 6, scale: 1 }),
    maxF: numeric("max_f", { precision: 6, scale: 1 }),
    inRange: boolean("in_range").notNull(),
    correctiveAction: text("corrective_action"),
    initials: text("initials"),
    loggedBy: text("logged_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("temp_readings_loc_date_idx").on(t.locationId, t.businessDate)],
);

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export const scheduleShifts = pgTable(
  "schedule_shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    /** Staff are named here so people without an OpsPlated login can be scheduled. */
    employeeName: text("employee_name").notNull(),
    /** Matching staff_members roster entry, filled when the name matches the roster. */
    staffMemberId: uuid("staff_member_id"),
    position: text("position"),
    shiftDate: date("shift_date").notNull(),
    /** Local wall-clock HH:MM. An end earlier than the start means the shift ends after midnight. */
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    breakMinutes: smallint("break_minutes").notNull().default(0),
    notes: text("notes"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("schedule_shifts_loc_date_idx").on(t.locationId, t.shiftDate)],
);

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

export const wasteEntries = pgTable(
  "waste_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    item: text("item").notNull(),
    quantity: qty("quantity").notNull(),
    unit: text("unit").notNull(),
    reason: wasteReasonEnum("reason").notNull(),
    /** What the waste cost, when known. Entered by hand. */
    estimatedCost: money("estimated_cost"),
    notes: text("notes"),
    loggedBy: text("logged_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("waste_entries_loc_date_idx").on(t.locationId, t.businessDate)],
);

// ---------------------------------------------------------------------------
// Employee requests
// ---------------------------------------------------------------------------

export const employeeRequests = pgTable(
  "employee_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    employeeName: text("employee_name").notNull(),
    staffMemberId: uuid("staff_member_id"),
    kind: employeeRequestKindEnum("kind").notNull(),
    startDate: date("start_date"),
    endDate: date("end_date"),
    details: text("details"),
    status: employeeRequestStatusEnum("status").notNull().default("pending"),
    response: text("response"),
    submittedBy: text("submitted_by").references(() => user.id),
    decidedBy: text("decided_by").references(() => user.id),
    decidedAt: ts("decided_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("employee_requests_loc_status_idx").on(t.locationId, t.status)],
);

// ---------------------------------------------------------------------------
// Prep chart
// ---------------------------------------------------------------------------

export const prepItems = pgTable(
  "prep_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    name: text("name").notNull(),
    unit: text("unit").notNull(),
    station: text("station"),
    /** Par level per day, Sunday first (7 values). */
    pars: qty("pars").array().notNull(),
    shelfLifeDays: smallint("shelf_life_days"),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("prep_items_loc_idx").on(t.locationId)],
);

/** One line of a day's prep chart. */
export const prepEntries = pgTable(
  "prep_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    prepItemId: uuid("prep_item_id").notNull().references(() => prepItems.id, { onDelete: "cascade" }),
    businessDate: date("business_date").notNull(),
    par: qty("par").notNull(),
    onHand: qty("on_hand"),
    /** What was actually prepped, when different from par minus on hand. */
    prepped: qty("prepped"),
    done: boolean("done").notNull().default(false),
    initials: text("initials"),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("prep_entries_item_date_uq").on(t.prepItemId, t.businessDate)],
);

// ---------------------------------------------------------------------------
// Budget: upcoming repairs, replacements, upgrades and remodels
// ---------------------------------------------------------------------------

export const budgetItems = pgTable(
  "budget_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    title: text("title").notNull(),
    category: budgetCategoryEnum("category").notNull(),
    priority: budgetPriorityEnum("priority").notNull().default("soon"),
    status: budgetStatusEnum("status").notNull().default("planned"),
    estimatedCost: money("estimated_cost"),
    /** When it should be done or bought by. */
    targetDate: date("target_date"),
    actualCost: money("actual_cost"),
    purchasedOn: date("purchased_on"),
    vendor: text("vendor"),
    notes: text("notes"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("budget_items_loc_status_idx").on(t.locationId, t.status)],
);
