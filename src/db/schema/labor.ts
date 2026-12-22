import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { documents, locations, organizations, salesReportStatusEnum } from "./app";
import { user } from "./auth";

/**
 * Labor and tips. Same conventions as app.ts: money is NUMERIC read as strings
 * and computed with Decimal, business dates are local `date`s, every row is
 * scoped to an organization and location.
 */

const money = (name: string) => numeric(name, { precision: 14, scale: 4 });
const hours = (name: string) => numeric(name, { precision: 10, scale: 4 });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const created = () => ts("created_at").notNull().defaultNow();
const updated = () => ts("updated_at").notNull().defaultNow();
const org = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
const loc = () =>
  uuid("location_id")
    .notNull()
    .references(() => locations.id);

export const tipPoolKindEnum = pgEnum("tip_pool_kind", ["in_store", "catering"]);
export const tipSplitMethodEnum = pgEnum("tip_split_method", ["hours", "even", "custom"]);
export const tipPoolStatusEnum = pgEnum("tip_pool_status", ["open", "paid"]);

export type SalaryPeriod = "year" | "week";

export interface StaffJob {
  position: string;
  /** Hourly rate for this position. Null means their base rate. */
  rate: string | null;
}

/** People who work at a location. Most never sign in; `userId` links the ones who do to their login. */
export const staffMembers = pgTable(
  "staff_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    name: text("name").notNull(),
    /** Their team login, once a manager has matched it on the employee page. */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    jobTitle: text("job_title"),
    /** Base hourly pay. Used to work out labor cost when a labor file has hours but no pay. */
    hourlyRate: money("hourly_rate"),
    /** Set when they are on salary: their pay each `salaryPeriod`, whatever hours they work. Null means hourly. */
    salaryAmount: money("salary_amount"),
    salaryPeriod: text("salary_period").$type<SalaryPeriod>().notNull().default("year"),
    /** Other positions this person can work, each with its own rate when it pays differently. */
    jobs: jsonb("jobs").$type<StaffJob[]>().notNull().default([]),
    phone: text("phone"),
    email: text("email"),
    hireDate: date("hire_date"),
    /** Hours a week they want at least / can work at most. The schedule warns outside these. */
    minHoursWeek: numeric("min_hours_week", { precision: 5, scale: 2 }),
    maxHoursWeek: numeric("max_hours_week", { precision: 5, scale: 2 }),
    maxDaysWeek: integer("max_days_week"),
    /** Manager-only notes ("closes Fridays only", "training on grill"). */
    notes: text("notes"),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("staff_members_loc_name_uq").on(t.locationId, sql`lower(${t.name})`),
    uniqueIndex("staff_members_loc_user_uq").on(t.locationId, t.userId),
  ],
);

/** One uploaded labor file (time cards or a payroll summary) for a date range. */
export const laborReports = pgTable(
  "labor_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    documentId: uuid("document_id").references(() => documents.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: salesReportStatusEnum("status").notNull().default("needs_review"),
    replacedById: uuid("replaced_by_id"),
    totalHours: hours("total_hours").notNull().default("0"),
    totalPay: money("total_pay").notNull().default("0"),
    employerTaxes: money("employer_taxes").notNull().default("0"),
    warnings: jsonb("warnings").$type<string[]>(),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: ts("approved_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("labor_reports_loc_dates_idx").on(t.locationId, t.startDate, t.endDate), check("labor_reports_valid_range", sql`${t.endDate} >= ${t.startDate}`)],
);

/** One row of a labor file: a shift, a day, or an employee's pay-period total. */
export const laborEntries = pgTable(
  "labor_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => laborReports.id, { onDelete: "cascade" }),
    staffId: uuid("staff_id").references(() => staffMembers.id),
    employeeName: text("employee_name").notNull(),
    jobTitle: text("job_title"),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    regularHours: hours("regular_hours").notNull().default("0"),
    overtimeHours: hours("overtime_hours").notNull().default("0"),
    hourlyRate: money("hourly_rate"),
    totalPay: money("total_pay"),
    /** True when total_pay was worked out from the staff member's pay rate rather than read from the file. */
    payFromRate: boolean("pay_from_rate").notNull().default(false),
    /** True when total_pay is this row's share of the person's salary. */
    payFromSalary: boolean("pay_from_salary").notNull().default(false),
    /** While pay_from_salary is true: the pay the file itself gave, to go back to if they become hourly. */
    filePay: money("file_pay"),
    /** For pay read from a file: the part of it that is extra pay for overtime. Null until worked out. */
    overtimePremium: money("overtime_premium"),
    /** True while overtime_premium is taken out of total_pay (the location's "No overtime rate" setting). */
    premiumRemoved: boolean("premium_removed").notNull().default(false),
    employerTaxes: money("employer_taxes").notNull().default("0"),
    sourceRow: integer("source_row"),
    raw: jsonb("raw"),
    createdAt: created(),
  },
  (t) => [index("labor_entries_report_idx").on(t.reportId), index("labor_entries_loc_dates_idx").on(t.locationId, t.startDate)],
);

/**
 * A pot of tips to split. In-store pools cover a day or a range and are
 * usually split by hours; catering pools cover one order and are split only
 * among the staff who worked it.
 */
export const tipPools = pgTable(
  "tip_pools",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    kind: tipPoolKindEnum("kind").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    /** Catering order name or number; optional note for in-store pools. */
    label: text("label"),
    totalTips: money("total_tips").notNull(),
    method: tipSplitMethodEnum("method").notNull(),
    status: tipPoolStatusEnum("status").notNull().default("open"),
    notes: text("notes"),
    paidAt: ts("paid_at"),
    paidBy: text("paid_by").references(() => user.id),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    index("tip_pools_loc_dates_idx").on(t.locationId, t.startDate),
    check("tip_pools_valid_range", sql`${t.endDate} >= ${t.startDate}`),
    check("tip_pools_nonnegative", sql`${t.totalTips} >= 0`),
  ],
);

export const tipShares = pgTable(
  "tip_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    poolId: uuid("pool_id")
      .notNull()
      .references(() => tipPools.id, { onDelete: "cascade" }),
    staffId: uuid("staff_id")
      .notNull()
      .references(() => staffMembers.id),
    hours: hours("hours"),
    amount: money("amount").notNull(),
    createdAt: created(),
  },
  (t) => [uniqueIndex("tip_shares_pool_staff_uq").on(t.poolId, t.staffId), index("tip_shares_staff_idx").on(t.staffId)],
);
