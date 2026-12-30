import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ClosedDate, WeekHours } from "@/domain/closures";
import { user } from "./auth";

/**
 * OpsPlated domain tables. Conventions (spec section 4):
 * - UUID keys, UTC timestamps, local business dates as `date`.
 * - Money and quantities are NUMERIC, read as strings, computed with Decimal.
 * - Every operational row carries organization_id and location_id.
 * - Posted ledger rows are immutable; corrections are reversals.
 */

const money = (name: string) => numeric(name, { precision: 14, scale: 4 });
const qty = (name: string) => numeric(name, { precision: 16, scale: 6 });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const created = () => ts("created_at").notNull().defaultNow();
const updated = () => ts("updated_at").notNull().defaultNow();

export const roleEnum = pgEnum("member_role", ["owner", "manager", "shift_lead", "employee", "viewer"]);
export const spendCategoryEnum = pgEnum("spend_category", ["food", "beverage", "packaging", "cleaning", "equipment", "other"]);
export const invoiceStatusEnum = pgEnum("invoice_status", [
  "uploaded",
  "extracting",
  "needs_review",
  "approved",
  "posted",
  "failed",
  "duplicate",
  "deleted",
]);
export const jobStatusEnum = pgEnum("job_status", ["queued", "running", "succeeded", "failed", "dead"]);
export const documentKindEnum = pgEnum("document_kind", ["invoice", "sales", "labor"]);
export const granularityEnum = pgEnum("sales_granularity", ["daily", "weekly", "period"]);
export const salesReportStatusEnum = pgEnum("sales_report_status", ["needs_review", "approved", "replaced", "rejected"]);
export const salesSourceEnum = pgEnum("sales_source", ["csv", "manual", "qu_pos"]);
export const postingKindEnum = pgEnum("posting_kind", ["purchase", "credit", "allocation", "reversal"]);

// ---------------------------------------------------------------------------
// Tenancy
// ---------------------------------------------------------------------------

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  demo: boolean("demo").notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
});

export const locations = pgTable(
  "locations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("America/New_York"),
    /** 0 = Sunday … 6 = Saturday */
    weekStart: smallint("week_start").notNull().default(1),
    /** Local time a business day ends, HH:MM (e.g. 04:00 for late-night stores). */
    businessDayCutoff: text("business_day_cutoff").notNull().default("04:00"),
    currency: text("currency").notNull().default("USD"),
    foodTargetPercent: numeric("food_target_percent", { precision: 6, scale: 3 }),
    laborTargetPercent: numeric("labor_target_percent", { precision: 6, scale: 3 }),
    /** Pay hours past the overtime limit at the regular rate instead of 1.5x, everywhere labor is costed. */
    noOvertimeRate: boolean("no_overtime_rate").notNull().default(false),
    /** Employer payroll taxes as a percent of wages, added to labor cost where a labor file doesn't include them. */
    payrollTaxPercent: numeric("payroll_tax_percent", { precision: 5, scale: 2 }).notNull().default("0"),
    /** Opening hours, Sunday to Saturday, null for a closed weekday. Null until set, which means open every day. */
    storeHours: jsonb("store_hours").$type<WeekHours>(),
    /** Holidays the store closes for every year (keys from HOLIDAYS). */
    closedHolidays: text("closed_holidays").array().notNull().default(sql`'{}'::text[]`),
    /** One-off closed days. */
    closedDates: jsonb("closed_dates").$type<ClosedDate[]>().notNull().default([]),
    /** Email alert kinds that are on (keys from EMAIL_ALERTS), and the logins that get them. */
    emailAlerts: text("email_alerts").array().notNull().default(sql`'{}'::text[]`),
    emailAlertUsers: text("email_alert_users").array().notNull().default(sql`'{}'::text[]`),
    /** Spend categories counted as food purchases. */
    cogsCategories: text("cogs_categories").array().notNull().default(sql`ARRAY['food']::text[]`),
    reconcileTolerance: money("reconcile_tolerance").notNull().default("0.02"),
    /** "separate": invoice tax and fees post to category "other". "proportional": spread across line categories. */
    feeAllocation: text("fee_allocation").notNull().default("separate"),
    deletedAt: ts("deleted_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("locations_org_idx").on(t.organizationId)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** null = every location in the organization (owners, accountants). */
    locationId: uuid("location_id").references(() => locations.id),
    role: roleEnum("role").notNull(),
    /** This person's own checklist. null = use the organization's checklist for their role. */
    permissions: text("permissions").array(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("memberships_user_org_loc_uq").on(t.userId, t.organizationId, t.locationId).where(sql`${t.locationId} is not null`),
    uniqueIndex("memberships_user_org_all_uq").on(t.userId, t.organizationId).where(sql`${t.locationId} is null`),
    index("memberships_user_idx").on(t.userId),
  ],
);

/** Alerts already emailed, so each goes out once, and so the daily limits can be counted. */
export const emailAlertLog = pgTable(
  "email_alert_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    /** What it was about on that business date, e.g. "temp:1", "checklist:<id>" or "labor". */
    alertKey: text("alert_key").notNull(),
    businessDate: date("business_date").notNull(),
    /** The business date it was emailed on. Labor alerts are filed under the start of their week instead. */
    sentOn: date("sent_on").notNull(),
    /** Alerts sent together in one email share a batch. */
    batchId: uuid("batch_id").notNull(),
    /** Emails the batch used: one per person. */
    emails: integer("emails").notNull(),
    sentAt: ts("sent_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("email_alert_log_loc_date_key_uq").on(t.locationId, t.businessDate, t.alertKey), index("email_alert_log_sent_idx").on(t.sentAt)],
);

/** An owner's checklist for a role across the organization. No row = the built-in defaults. */
export const rolePermissions = pgTable(
  "role_permissions",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    role: roleEnum("role").notNull(),
    permissions: text("permissions").array().notNull(),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("role_permissions_org_role_uq").on(t.organizationId, t.role)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id").references(() => locations.id),
    actorUserId: text("actor_user_id").references(() => user.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    data: jsonb("data"),
    createdAt: created(),
  },
  (t) => [index("audit_org_loc_created_idx").on(t.organizationId, t.locationId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Vendors and products
// ---------------------------------------------------------------------------

export const vendors = pgTable(
  "vendors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    /** Import template id (e.g. "generic", "pfg"). */
    templateId: text("template_id").notNull().default("generic"),
    deletedAt: ts("deleted_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("vendors_org_name_uq").on(t.organizationId, t.normalizedName)],
);

export const vendorProducts = pgTable(
  "vendor_products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => vendors.id),
    sku: text("sku").notNull(),
    description: text("description"),
    category: spendCategoryEnum("category").notNull(),
    purchaseUnit: text("purchase_unit"),
    /** Filled in P2 when the ingredient catalog exists. */
    ingredientId: uuid("ingredient_id"),
    packQuantity: qty("pack_quantity"),
    packUnit: text("pack_unit"),
    baseQuantityPerPack: qty("base_quantity_per_pack"),
    /** Billed by actual weight; receipts use the invoice line's weight. */
    catchWeight: boolean("catch_weight").notNull().default(false),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("vendor_products_vendor_sku_uq").on(t.vendorId, t.sku)],
);

// ---------------------------------------------------------------------------
// Documents and jobs
// ---------------------------------------------------------------------------

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    kind: documentKindEnum("kind").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    sha256: text("sha256").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    originalName: text("original_name").notNull(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => user.id),
    createdAt: created(),
    /** Set when an upload whose records were posted is deleted; the row stays for the ledger history. */
    deletedAt: ts("deleted_at"),
  },
  (t) => [uniqueIndex("documents_loc_kind_hash_uq").on(t.locationId, t.kind, t.sha256).where(sql`${t.deletedAt} is null`)],
);

export const importJobs = pgTable(
  "import_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id),
    type: text("type").notNull(),
    status: jobStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedAt: ts("locked_at"),
    lockedBy: text("locked_by"),
    error: text("error"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("import_jobs_ready_idx").on(t.status, t.runAfter)],
);

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id),
    vendorId: uuid("vendor_id").references(() => vendors.id),
    vendorNameRaw: text("vendor_name_raw"),
    invoiceNumber: text("invoice_number"),
    identityKey: text("identity_key"),
    deliveryDate: date("delivery_date"),
    subtotal: money("subtotal"),
    tax: money("tax"),
    fees: money("fees"),
    discount: money("discount"),
    total: money("total"),
    currency: text("currency").notNull().default("USD"),
    isCreditMemo: boolean("is_credit_memo").notNull().default(false),
    /** For credit memos: were physical goods returned? Affects inventory only (P2). */
    goodsReturned: boolean("goods_returned"),
    status: invoiceStatusEnum("status").notNull().default("uploaded"),
    duplicateOfId: uuid("duplicate_of_id"),
    duplicateOverrideBy: text("duplicate_override_by").references(() => user.id),
    duplicateOverrideReason: text("duplicate_override_reason"),
    /** Original extractor output, kept verbatim for provenance. */
    extraction: jsonb("extraction"),
    extractionError: text("extraction_error"),
    /** Optimistic locking: incremented on every edit. */
    version: integer("version").notNull().default(1),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: ts("approved_at"),
    postedAt: ts("posted_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    index("invoices_loc_date_idx").on(t.locationId, t.deliveryDate),
    index("invoices_loc_status_idx").on(t.locationId, t.status),
    // One live invoice per vendor + number unless a manager approved a duplicate exception.
    uniqueIndex("invoices_identity_live_uq")
      .on(t.locationId, t.identityKey)
      .where(sql`${t.status} in ('approved','posted') and ${t.duplicateOverrideBy} is null`),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    lineNumber: integer("line_number").notNull(),
    sku: text("sku"),
    description: text("description"),
    quantity: qty("quantity"),
    unit: text("unit"),
    packSize: text("pack_size"),
    unitPrice: money("unit_price"),
    lineTotal: money("line_total"),
    catchWeight: qty("catch_weight"),
    category: spendCategoryEnum("category"),
    vendorProductId: uuid("vendor_product_id").references(() => vendorProducts.id),
    /** Raw extracted fields with provenance and confidence. */
    raw: jsonb("raw"),
    confidence: numeric("confidence", { precision: 4, scale: 3 }),
    /** Lines are never deleted once an invoice has been posted; removed lines are flagged. */
    removed: boolean("removed").notNull().default(false),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("invoice_lines_invoice_line_uq").on(t.invoiceId, t.lineNumber)],
);

/** Immutable purchase ledger. Posting is idempotent through source_key. */
export const purchasePostings = pgTable(
  "purchase_postings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    invoiceLineId: uuid("invoice_line_id").references(() => invoiceLines.id),
    vendorId: uuid("vendor_id").references(() => vendors.id),
    businessDate: date("business_date").notNull(),
    category: spendCategoryEnum("category").notNull(),
    kind: postingKindEnum("kind").notNull(),
    amount: money("amount").notNull(),
    sourceKey: text("source_key").notNull().unique(),
    reversalOfId: uuid("reversal_of_id"),
    postedBy: text("posted_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("purchase_postings_loc_date_idx").on(t.locationId, t.businessDate)],
);

export const priceHistory = pgTable(
  "price_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    vendorProductId: uuid("vendor_product_id")
      .notNull()
      .references(() => vendorProducts.id),
    invoiceLineId: uuid("invoice_line_id")
      .notNull()
      .unique()
      .references(() => invoiceLines.id),
    effectiveDate: date("effective_date").notNull(),
    unitPrice: money("unit_price").notNull(),
    unit: text("unit"),
    /** Cost per ingredient base unit; null until pack conversion is known (P2). */
    normalizedUnitCost: numeric("normalized_unit_cost", { precision: 20, scale: 10 }),
    createdAt: created(),
  },
  (t) => [index("price_history_product_date_idx").on(t.vendorProductId, t.effectiveDate)],
);

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

export const salesReports = pgTable(
  "sales_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    documentId: uuid("document_id").references(() => documents.id),
    source: salesSourceEnum("source").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: salesReportStatusEnum("status").notNull().default("needs_review"),
    replacedById: uuid("replaced_by_id"),
    warnings: jsonb("warnings"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: ts("approved_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("sales_reports_loc_dates_idx").on(t.locationId, t.startDate)],
);

/**
 * One row per reported period (a day, or a whole week kept as a week).
 * `active` rows are protected from overlapping by an exclusion constraint
 * added in a custom migration (btree_gist on location + daterange).
 */
export const salesPeriods = pgTable(
  "sales_periods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    reportId: uuid("report_id")
      .notNull()
      .references(() => salesReports.id, { onDelete: "cascade" }),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    granularity: granularityEnum("granularity").notNull(),
    netFoodSales: money("net_food_sales"),
    netBeverageSales: money("net_beverage_sales"),
    netOtherSales: money("net_other_sales"),
    netSales: money("net_sales"),
    discounts: money("discounts").notNull().default("0"),
    refunds: money("refunds").notNull().default("0"),
    tax: money("tax").notNull().default("0"),
    tips: money("tips").notNull().default("0"),
    giftCardSold: money("gift_card_sold").notNull().default("0"),
    /** Number of checks (orders) in the period, for average check. Null when the POS export doesn't give it. */
    checkCount: integer("check_count"),
    active: boolean("active").notNull().default(false),
    raw: jsonb("raw"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("sales_periods_loc_dates_idx").on(t.locationId, t.startDate, t.endDate)],
);
