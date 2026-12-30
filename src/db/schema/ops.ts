import {
  boolean,
  jsonb,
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
import type { BakerOff, PrepDays } from "@/domain/closures";
import { locations, organizations } from "./app";
import { user } from "./auth";
import { ingredients, menuItems, recipes } from "./inventory";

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
    /** Which of the day's checks this item is temped on. Null means every check. */
    rounds: smallint("rounds").array(),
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
    /** Staff are named here so people without an OpsPlated login can be scheduled. Null is an open shift anyone can pick up. */
    employeeName: text("employee_name"),
    /** Matching staff_members roster entry, filled when the name matches the roster. */
    staffMemberId: uuid("staff_member_id"),
    position: text("position"),
    shiftDate: date("shift_date").notNull(),
    /** Local wall-clock HH:MM. An end earlier than the start means the shift ends after midnight. */
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    breakMinutes: smallint("break_minutes").notNull().default(0),
    notes: text("notes"),
    /** Placed by auto-fill and not touched since. Cleared by an edit or by posting the week. */
    autoFilled: boolean("auto_filled").notNull().default(false),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("schedule_shifts_loc_date_idx").on(t.locationId, t.shiftDate)],
);

/** A schedule week's state: when it was posted for the team, and when it last changed. */
/** A manager's own sales estimate for a day, used instead of the forecast (closed for a holiday, a big catering, a local event). */
export const salesEstimates = pgTable(
  "sales_estimates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    estimateDate: date("estimate_date").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("sales_estimates_loc_date_uq").on(t.locationId, t.estimateDate)],
);

export const scheduleWeeks = pgTable(
  "schedule_weeks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    weekStart: date("week_start").notNull(),
    publishedAt: ts("published_at"),
    publishedBy: text("published_by").references(() => user.id),
    /** Last time a shift in the week was added, changed or removed. */
    changedAt: ts("changed_at"),
    /** A note shown at the top of the week for everyone ("Inventory Sunday night, all hands"). */
    note: text("note"),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("schedule_weeks_loc_week_uq").on(t.locationId, t.weekStart)],
);

export const DAY_NOTE_KINDS = ["note", "alert", "catering", "event", "delivery", "holiday", "blackout"] as const;
export type DayNoteKind = (typeof DAY_NOTE_KINDS)[number];

/** Notes pinned to a day on the schedule: alerts, caterings, events, trucks, holidays and time-off blackouts. */
export const scheduleDayNotes = pgTable(
  "schedule_day_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    noteDate: date("note_date").notNull(),
    kind: text("kind").$type<DayNoteKind>().notNull().default("note"),
    title: text("title").notNull(),
    details: text("details"),
    /** Optional HH:MM, e.g. when a catering is due out. */
    atTime: text("at_time"),
    /** Catering head count or order size, when it matters for staffing. */
    headcount: integer("headcount"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("schedule_day_notes_loc_date_idx").on(t.locationId, t.noteDate)],
);

export interface SchedulePosition {
  name: string;
  /** Hex color for the shift chips. */
  color: string;
}

export interface ShiftPreset {
  label: string;
  start: string;
  end: string;
  breakMinutes: number;
  position: string | null;
}

/** How many people a position needs for one shift time, by weekday. Auto-fill drafts from these. */
export interface StaffingNeed {
  position: string;
  start: string;
  end: string;
  breakMinutes: number;
  /** Sunday to Saturday. */
  counts: number[];
}

/** Per-location schedule setup: positions and their colors, one-click shift times, labor target. */
export const scheduleSettings = pgTable(
  "schedule_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    positions: jsonb("positions").$type<SchedulePosition[]>(),
    presets: jsonb("presets").$type<ShiftPreset[]>(),
    staffingNeeds: jsonb("staffing_needs").$type<StaffingNeed[]>(),
    /** Target labor cost as a percent of sales. */
    laborTargetPct: numeric("labor_target_pct", { precision: 5, scale: 2 }),
    /** Weekly hours after which overtime (1.5x) starts. */
    overtimeAfter: numeric("overtime_after", { precision: 5, scale: 2 }).notNull().default("40"),
    /** Hours shown on the day view's coverage chart. */
    dayStart: text("day_start").notNull().default("06:00"),
    dayEnd: text("day_end").notNull().default("23:00"),
    /** A manager approves every shift swap and open-shift pick-up. Off lets them go through once both people agree. */
    swapNeedsApproval: boolean("swap_needs_approval").notNull().default(true),
    /** Shifts only go to employees matched to a team login. Each store turns it on for itself. */
    requireLogin: boolean("require_login").notNull().default(false),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("schedule_settings_loc_uq").on(t.locationId)],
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
    /** Time off for part of a day: both set. Null means the whole day. */
    fromTime: text("from_time"),
    toTime: text("to_time"),
    /**
     * Shift swap: the shift, and who takes it (null = post it as an open shift). The start date and
     * from/to times hold the shift as it was when asked, so a later change can be noticed.
     */
    shiftId: uuid("shift_id"),
    coverName: text("cover_name"),
    /** Whether the cover said yes in the app. Null when they weren't asked (no login, or nobody named). */
    coverStatus: text("cover_status").$type<"asked" | "yes" | "no">(),
    coverAnsweredAt: ts("cover_answered_at"),
    /** Two-way trade: the cover's shift that the asker takes in return, as it was when asked. */
    tradeShiftId: uuid("trade_shift_id"),
    tradeDate: date("trade_date"),
    tradeFromTime: text("trade_from_time"),
    tradeToTime: text("trade_to_time"),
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
    /**
     * What sales use up this item, for estimating how much to prep. At most one is set:
     * an ingredient (bread, sliced meat), a prep recipe (chicken salad) or a menu item
     * sold as is (cookies, Cinnabons). None set means the fixed pars are used.
     */
    ingredientId: uuid("ingredient_id").references(() => ingredients.id, { onDelete: "set null" }),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    menuItemId: uuid("menu_item_id").references(() => menuItems.id, { onDelete: "set null" }),
    /** One prep unit holds this much of the linked source, e.g. 1 pan = 3 lb, or 1 tray = 12 sold. */
    perUnitQuantity: qty("per_unit_quantity"),
    perUnitUnit: text("per_unit_unit"),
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

/**
 * A day's prep sheet: created for a date, it lists every ingredient, prep recipe and
 * sold-as-is item with the amount needed to last until the cover time the next day.
 * Staff enter what's on hand and the sheet works out what to make.
 */
export const prepSheets = pgTable(
  "prep_sheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    /** counting until counts are saved, then counted. */
    status: text("status").notNull().default("counting"),
    /** Settings the estimate was made with, the days it covers (missing on sheets from before closed days existed), and what bread covers when the baker is off the next day. */
    settings: jsonb("settings").$type<{ countAt: string; coverUntil: string; coverShare: number; cushionPct: number; days?: PrepDays; bakerOff?: BakerOff }>().notNull(),
    /** How many same-weekday days of item sales the estimate used, for the day and the next day. */
    todayDays: smallint("today_days").notNull().default(0),
    tomorrowDays: smallint("tomorrow_days").notNull().default(0),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    countedBy: text("counted_by").references(() => user.id),
    countedAt: ts("counted_at"),
    initials: text("initials"),
  },
  (t) => [uniqueIndex("prep_sheets_loc_date_uq").on(t.locationId, t.businessDate)],
);

export const prepSheetLines = pgTable(
  "prep_sheet_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    sheetId: uuid("sheet_id").notNull().references(() => prepSheets.id, { onDelete: "cascade" }),
    /** "i:<ingredientId>", "r:<recipeId>" or "m:<menuItemId>". */
    nodeKey: text("node_key").notNull(),
    name: text("name").notNull(),
    groupName: text("group_name").notNull(),
    unit: text("unit").notNull(),
    whole: boolean("whole").notNull().default(false),
    need: qty("need").notNull(),
    todayAvg: qty("today_avg"),
    tomorrowAvg: qty("tomorrow_avg"),
    onHand: qty("on_hand"),
    toMake: qty("to_make"),
    made: boolean("made").notNull().default(false),
    /** On this day's sheet only, not one of the everyday items. */
    added: boolean("added").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("prep_sheet_lines_sheet_node_uq").on(t.sheetId, t.nodeKey)],
);

/**
 * Per-item prep rules for one store, on top of the store's estimate settings. An item can
 * cover only part of the prep day (Cinnabons baked fresh after 1 PM, au jus made daily),
 * be counted in packs (half-gallon soup bags) with a most-per-day cap, and show a shelf life.
 */
export const prepItemRules = pgTable(
  "prep_item_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    /** "i:<ingredientId>", "r:<recipeId>" or "m:<menuItemId>". */
    nodeKey: text("node_key").notNull(),
    /** Cover only the prep day, until this time ("13:00"). Null follows the store setting (into the next day). */
    coverUntil: text("cover_until"),
    /** Share of the day's sales sold by coverUntil, 0 to 100. */
    coverShare: numeric("cover_share", { precision: 5, scale: 2 }),
    /** Count and make in packs of this size, e.g. 0.5 gal. */
    packQuantity: qty("pack_quantity"),
    packUnit: text("pack_unit"),
    /** What a pack is called, e.g. "bag". */
    packLabel: text("pack_label"),
    /** Never need more than this many (packs when a pack is set, else the item's unit). */
    maxNeed: qty("max_need"),
    /** Never need less than this on Monday to Friday prep days, or on Saturday and Sunday. */
    minNeed: qty("min_need"),
    minNeedWeekend: qty("min_need_weekend"),
    /** Always need exactly this many, whatever sales say (au jus: 1 bag a day). */
    fixedNeed: qty("fixed_need"),
    shelfLifeHours: smallint("shelf_life_hours"),
    /** Cushion percent for this item in place of the store's (rye at 25 instead of 10). */
    cushionPct: numeric("cushion_pct", { precision: 5, scale: 2 }),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("prep_item_rules_loc_node_uq").on(t.locationId, t.nodeKey)],
);

/**
 * An extra amount of one item on one day's prep sheet, on top of the estimate:
 * e.g. 50 small sourdough buns for a catering. Entered ahead of time for any upcoming day.
 */
export const prepExtras = pgTable(
  "prep_extras",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    /** "i:<ingredientId>", "r:<recipeId>" or "m:<menuItemId>". */
    nodeKey: text("node_key").notNull(),
    /** In the unit the item is counted in on the sheet. */
    quantity: qty("quantity").notNull(),
    /** What it's for, e.g. "Catering: Smith office". */
    note: text("note"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("prep_extras_loc_date_idx").on(t.locationId, t.businessDate)],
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

// ---------------------------------------------------------------------------
// Kitchen settings: check names and times, hidden tabs, notification toggles
// ---------------------------------------------------------------------------

export interface TempCheckSetting {
  round: number;
  label: string;
  /** Local wall-clock HH:MM the check is due. */
  time: string;
}

export const kitchenSettings = pgTable(
  "kitchen_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    /** The day's temp checks. Null uses the default four. */
    tempChecks: jsonb("temp_checks").$type<TempCheckSetting[]>(),
    /** How many items to temp per check, by lowercase station name. 0 means every item. Stations not listed use the default. */
    tempPicks: jsonb("temp_picks").$type<Record<string, number>>().notNull().default({}),
    /** Minutes after a check's time before it counts as missed. */
    lateAfterMinutes: smallint("late_after_minutes").notNull().default(60),
    /** Kitchen sections a manager has hidden from the Kitchen page. */
    hiddenFeatures: text("hidden_features").array().notNull().default([]),
    /** Notification kinds turned off. Everything is on unless listed here. */
    mutedAlerts: text("muted_alerts").array().notNull().default([]),
    /** When the prep count is taken: open (morning), after_lunch or close. */
    prepCountAt: text("prep_count_at").notNull().default("open"),
    /** The time prep has to last until the next day (label for the estimate). */
    prepCoverUntil: text("prep_cover_until").notNull().default("14:00"),
    /** Percent of a day's sales done by prepCoverUntil. */
    prepCoverShare: smallint("prep_cover_share").notNull().default(60),
    /** Extra percent added on top of the estimate. */
    prepCushionPct: smallint("prep_cushion_pct").notNull().default(10),
    /** Items taken off the sheet before everyday items existed. Only used while prepDefault is null. */
    prepHidden: text("prep_hidden").array().notNull().default([]),
    /** The everyday prep sheet: node keys (such as "i:<id>") every new sheet starts with. Null until a manager saves it. */
    prepDefault: text("prep_default").array(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("kitchen_settings_loc_uq").on(t.locationId)],
);

// ---------------------------------------------------------------------------
// Temp log sign-off and thermometer calibration
// ---------------------------------------------------------------------------

/** A manager's review of a day's temp log. One per day. */
export const tempSignoffs = pgTable(
  "temp_signoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    initials: text("initials").notNull(),
    note: text("note"),
    signedBy: text("signed_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [uniqueIndex("temp_signoffs_loc_date_uq").on(t.locationId, t.businessDate)],
);

/** No longer shown or written. Kept because past calibrations may be food safety records. */
export const thermometerCalibrations = pgTable(
  "thermometer_calibrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    thermometer: text("thermometer").notNull(),
    /** "ice" (should read 32°F) or "boiling" (212°F at sea level). */
    method: text("method").notNull(),
    readingF: numeric("reading_f", { precision: 6, scale: 1 }).notNull(),
    passed: boolean("passed").notNull(),
    correctiveAction: text("corrective_action"),
    initials: text("initials").notNull(),
    loggedBy: text("logged_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("thermometer_calibrations_loc_date_idx").on(t.locationId, t.businessDate)],
);

// ---------------------------------------------------------------------------
// Employee availability
// ---------------------------------------------------------------------------

/** When someone can work on a weekday. No times and not unavailable means any time. */
export const staffAvailability = pgTable(
  "staff_availability",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    employeeName: text("employee_name").notNull(),
    staffMemberId: uuid("staff_member_id"),
    /** 0 = Sunday. */
    weekday: smallint("weekday").notNull(),
    unavailable: boolean("unavailable").notNull().default(false),
    fromTime: text("from_time"),
    toTime: text("to_time"),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("staff_availability_loc_name_day_uq").on(t.locationId, t.employeeName, t.weekday)],
);

// ---------------------------------------------------------------------------
// Order guide
// ---------------------------------------------------------------------------

export const orderGuideItems = pgTable(
  "order_guide_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    name: text("name").notNull(),
    vendor: text("vendor"),
    /** What it's ordered in: "case", "bag", "each". */
    unit: text("unit").notNull(),
    par: qty("par").notNull(),
    storageArea: text("storage_area"),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("order_guide_items_loc_idx").on(t.locationId)],
);

/** One line of an order: what was on hand and what was ordered on a date. */
export const orderGuideEntries = pgTable(
  "order_guide_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    itemId: uuid("item_id").notNull().references(() => orderGuideItems.id, { onDelete: "cascade" }),
    businessDate: date("business_date").notNull(),
    par: qty("par").notNull(),
    onHand: qty("on_hand"),
    orderQty: qty("order_qty"),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("order_guide_entries_item_date_uq").on(t.itemId, t.businessDate)],
);

// ---------------------------------------------------------------------------
// Opening, closing and cleaning checklists
// ---------------------------------------------------------------------------

export const checklists = pgTable(
  "checklists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    name: text("name").notNull(),
    /** open, mid, close, weekly. Null means any shift. */
    shift: text("shift"),
    /** line, prep, front, dish, manager. Null means everyone. */
    position: text("position"),
    /** Optional HH:MM it should be finished by. */
    dueTime: text("due_time"),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
  },
  (t) => [index("checklists_loc_idx").on(t.locationId)],
);

export const checklistTasks = pgTable(
  "checklist_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    checklistId: uuid("checklist_id").notNull().references(() => checklists.id, { onDelete: "cascade" }),
    /** Group within the list, e.g. "Cleaning" or "Stocking". */
    section: text("section"),
    title: text("title").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
  },
  (t) => [index("checklist_tasks_list_idx").on(t.checklistId)],
);

export const checklistCompletions = pgTable(
  "checklist_completions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    taskId: uuid("task_id").notNull().references(() => checklistTasks.id, { onDelete: "cascade" }),
    businessDate: date("business_date").notNull(),
    initials: text("initials"),
    doneBy: text("done_by").references(() => user.id),
    doneAt: ts("done_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("checklist_completions_task_date_uq").on(t.taskId, t.businessDate)],
);

/**
 * Checklists a manager assigned to one person's login. Someone with rows here sees only those
 * lists; someone with none sees every list and picks by shift and position.
 */
export const checklistAssignments = pgTable(
  "checklist_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    checklistId: uuid("checklist_id").notNull().references(() => checklists.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: created(),
  },
  (t) => [uniqueIndex("checklist_assignments_list_user_uq").on(t.checklistId, t.userId), index("checklist_assignments_loc_user_idx").on(t.locationId, t.userId)],
);

// ---------------------------------------------------------------------------
// Manager log book and end-of-day report
// ---------------------------------------------------------------------------

export const managerLogEntries = pgTable(
  "manager_log_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    category: text("category").notNull(),
    body: text("body").notNull(),
    initials: text("initials"),
    authorId: text("author_id").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("manager_log_entries_loc_date_idx").on(t.locationId, t.businessDate)],
);

export const endOfDayReports = pgTable(
  "end_of_day_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    businessDate: date("business_date").notNull(),
    /** Cash counted minus cash expected. Negative is short. */
    cashOverShort: money("cash_over_short"),
    deposit: money("deposit"),
    notes: text("notes"),
    initials: text("initials"),
    signedBy: text("signed_by").references(() => user.id),
    signedAt: ts("signed_at"),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("end_of_day_reports_loc_date_uq").on(t.locationId, t.businessDate)],
);
