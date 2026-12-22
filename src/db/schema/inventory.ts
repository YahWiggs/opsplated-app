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
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { documents, invoiceLines, locations, organizations, salesReportStatusEnum, spendCategoryEnum } from "./app";
import { user } from "./auth";

/**
 * P2: ingredient catalog, inventory ledger, counts, menu items, recipes and item-level sales.
 * Same conventions as app.ts. Unit costs are per base unit (g, ml, each), so they need
 * more decimal places than money.
 */

const money = (name: string) => numeric(name, { precision: 14, scale: 4 });
const qty = (name: string) => numeric(name, { precision: 16, scale: 6 });
const unitCost = (name: string) => numeric(name, { precision: 20, scale: 10 });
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

export const baseUnitEnum = pgEnum("ingredient_base_unit", ["g", "ml", "each"]);
export const movementTypeEnum = pgEnum("inventory_movement_type", [
  "receipt",
  "return",
  "transfer_in",
  "transfer_out",
  "waste",
  "adjustment",
  "reversal",
]);
export const countTypeEnum = pgEnum("count_type", ["opening", "full", "spot"]);
export const countStatusEnum = pgEnum("count_status", ["draft", "approved", "voided"]);
export const countLineStatusEnum = pgEnum("count_line_status", ["missing", "counted"]);
export const recipeKindEnum = pgEnum("recipe_kind", ["menu", "prep"]);

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const ingredients = pgTable(
  "ingredients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    name: text("name").notNull(),
    category: spendCategoryEnum("category").notNull().default("food"),
    baseUnit: baseUnitEnum("base_unit").notNull(),
    displayUnit: text("display_unit"),
    densityGPerMl: numeric("density_g_per_ml", { precision: 12, scale: 6 }),
    eachWeightG: numeric("each_weight_g", { precision: 14, scale: 6 }),
    /** Ingredient-specific units, e.g. {"case": "24", "bunch": "150"}, in base units. */
    customUnits: jsonb("custom_units").$type<Record<string, string>>().notNull().default({}),
    storageArea: text("storage_area"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("ingredients_org_name_uq").on(t.organizationId, sql`lower(${t.name})`),
    index("ingredients_org_idx").on(t.organizationId, t.active),
  ],
);

// ---------------------------------------------------------------------------
// Inventory ledger
// ---------------------------------------------------------------------------

/** Immutable stock movements in base units. Idempotent through source_key. */
export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    occurredAt: ts("occurred_at").notNull(),
    businessDate: date("business_date").notNull(),
    type: movementTypeEnum("type").notNull(),
    quantity: qty("quantity").notNull(),
    unitCost: unitCost("unit_cost"),
    invoiceLineId: uuid("invoice_line_id").references(() => invoiceLines.id),
    sourceKey: text("source_key").notNull().unique(),
    reversalOfId: uuid("reversal_of_id"),
    note: text("note"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [
    index("inventory_movements_loc_ing_at_idx").on(t.locationId, t.ingredientId, t.occurredAt),
    index("inventory_movements_loc_date_idx").on(t.locationId, t.businessDate),
  ],
);

export const countSessions = pgTable(
  "count_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    type: countTypeEnum("type").notNull(),
    /** Close of this business date. */
    businessDate: date("business_date").notNull(),
    asOf: ts("as_of").notNull(),
    status: countStatusEnum("status").notNull().default("draft"),
    /** Set at approval: every in-scope ingredient counted (explicit zero allowed) and costed. */
    complete: boolean("complete").notNull().default(false),
    valuation: jsonb("valuation").$type<Record<string, string>>(),
    totalValue: money("total_value"),
    missingCount: integer("missing_count"),
    missingCost: integer("missing_cost"),
    notes: text("notes"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: ts("approved_at"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    index("count_sessions_loc_date_idx").on(t.locationId, t.businessDate),
    // One approved boundary count per location per business date.
    uniqueIndex("count_sessions_boundary_uq")
      .on(t.locationId, t.businessDate)
      .where(sql`${t.status} = 'approved' and ${t.type} in ('opening','full')`),
  ],
);

export const countLines = pgTable(
  "count_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => countSessions.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    cases: qty("cases"),
    caseSizeBase: qty("case_size_base"),
    partialQuantity: qty("partial_quantity"),
    partialUnit: text("partial_unit"),
    tare: qty("tare"),
    status: countLineStatusEnum("status").notNull().default("missing"),
    quantityBase: qty("quantity_base"),
    /** Snapshot at approval. */
    unitCost: unitCost("unit_cost"),
    costSource: text("cost_source"),
    /** Manager-entered cost per display unit for items with no invoice history (opening counts). */
    manualUnitCost: money("manual_unit_cost"),
    value: money("value"),
    countedBy: text("counted_by").references(() => user.id),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("count_lines_session_ing_uq").on(t.sessionId, t.ingredientId)],
);

// ---------------------------------------------------------------------------
// Menu, recipes and item sales
// ---------------------------------------------------------------------------

export const recipes = pgTable(
  "recipes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    name: text("name").notNull(),
    kind: recipeKindEnum("kind").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("recipes_org_name_uq").on(t.organizationId, sql`lower(${t.name})`)],
);

/**
 * A recipe book is one batch of recipe updates, such as "Schlotzsky's Q4 2026": a franchise
 * set, a CSV import or hand edits. Each version belongs to the book it was added in, so
 * the recipes tab can list books (cheap) instead of every recipe, and past books stay as history.
 */
export const recipeBooks = pgTable(
  "recipe_books",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    name: text("name").notNull(),
    /** franchise | import | manual | existing (created when books were introduced). */
    source: text("source").notNull(),
    /** Earliest effective date of the versions in the book. */
    effectiveFrom: date("effective_from").notNull(),
    notes: text("notes"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [index("recipe_books_org_from_idx").on(t.organizationId, t.effectiveFrom)],
);

/** Versions are immutable. A change is a new version with a later effective date. */
export const recipeVersions = pgTable(
  "recipe_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id),
    version: integer("version").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    yieldQuantity: qty("yield_quantity").notNull(),
    yieldUnit: text("yield_unit").notNull(),
    notes: text("notes"),
    bookId: uuid("book_id").references(() => recipeBooks.id),
    createdBy: text("created_by").references(() => user.id),
    createdAt: created(),
  },
  (t) => [
    index("recipe_versions_book_idx").on(t.bookId),
    uniqueIndex("recipe_versions_recipe_version_uq").on(t.recipeId, t.version),
    uniqueIndex("recipe_versions_recipe_from_uq").on(t.recipeId, t.effectiveFrom),
  ],
);

export const recipeLines = pgTable(
  "recipe_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => recipeVersions.id),
    lineNumber: integer("line_number").notNull(),
    ingredientId: uuid("ingredient_id").references(() => ingredients.id),
    subRecipeId: uuid("sub_recipe_id").references(() => recipes.id),
    quantity: qty("quantity").notNull(),
    unit: text("unit").notNull(),
    trimYield: numeric("trim_yield", { precision: 7, scale: 6 }).notNull().default("1"),
  },
  (t) => [uniqueIndex("recipe_lines_version_line_uq").on(t.versionId, t.lineNumber)],
);

export const menuItems = pgTable(
  "menu_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    name: text("name").notNull(),
    salesCategory: text("sales_category").notNull().default("food"),
    recipeId: uuid("recipe_id").references(() => recipes.id),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("menu_items_org_name_uq").on(t.organizationId, sql`lower(${t.name})`)],
);

export const modifiers = pgTable(
  "modifiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: created(),
  },
  (t) => [uniqueIndex("modifiers_org_name_uq").on(t.organizationId, sql`lower(${t.name})`)],
);

export const modifierLines = pgTable("modifier_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: org(),
  modifierId: uuid("modifier_id")
    .notNull()
    .references(() => modifiers.id, { onDelete: "cascade" }),
  ingredientId: uuid("ingredient_id")
    .notNull()
    .references(() => ingredients.id),
  /** Signed: negative removes an ingredient (e.g. "no bun"). */
  quantity: qty("quantity").notNull(),
  unit: text("unit").notNull(),
});

/** POS item names mapped to a menu item or a modifier. */
export const posAliases = pgTable(
  "pos_aliases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    alias: text("alias").notNull(),
    menuItemId: uuid("menu_item_id").references(() => menuItems.id),
    modifierId: uuid("modifier_id").references(() => modifiers.id),
    /** Explicitly ignored names (e.g. "Gift card", "Open food"). */
    ignored: boolean("ignored").notNull().default(false),
    createdAt: created(),
  },
  (t) => [uniqueIndex("pos_aliases_org_alias_uq").on(t.organizationId, t.alias)],
);

export const itemSalesImports = pgTable(
  "item_sales_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    documentId: uuid("document_id").references(() => documents.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: salesReportStatusEnum("status").notNull().default("needs_review"),
    /** Active imports may not overlap (exclusion constraint in a custom migration). */
    active: boolean("active").notNull().default(false),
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
  (t) => [index("item_sales_imports_loc_dates_idx").on(t.locationId, t.startDate, t.endDate)],
);

export const itemSalesLines = pgTable(
  "item_sales_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: org(),
    locationId: loc(),
    importId: uuid("import_id")
      .notNull()
      .references(() => itemSalesImports.id, { onDelete: "cascade" }),
    lineNumber: integer("line_number").notNull(),
    /** Null when the export is a period total rather than per day. */
    businessDate: date("business_date"),
    rawName: text("raw_name").notNull(),
    alias: text("alias").notNull(),
    quantity: qty("quantity").notNull(),
    preparedVoids: qty("prepared_voids").notNull().default("0"),
    netSales: money("net_sales"),
  },
  (t) => [
    uniqueIndex("item_sales_lines_import_line_uq").on(t.importId, t.lineNumber),
    index("item_sales_lines_alias_idx").on(t.organizationId, t.alias),
  ],
);

// ---------------------------------------------------------------------------
// Franchise recipe sets
// ---------------------------------------------------------------------------

export interface FranchiseTemplateIngredient {
  name: string;
  category: string;
  baseUnit: string;
  densityGPerMl: string | null;
  eachWeightG: string | null;
  customUnits: Record<string, string>;
  /** Distributor item number used to link a store's purchased products automatically. */
  itemNumber: string | null;
  /** Pack notation for that item, e.g. "4/5 LB", used when linking. */
  pack: string | null;
  /** The source store's ingredient this came from, so renaming it there doesn't add it to the set twice. */
  sourceId?: string;
}

/**
 * Brand-wide starter catalogs (ingredients + recipes) that a store can copy into its own
 * organization. Platform-level, not tenant data: applying one copies rows into the tenant,
 * and nothing in a tenant ever points back here. Content is uploaded by platform admins
 * and never lives in the code repository.
 */
export const franchiseTemplates = pgTable("franchise_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  ingredients: jsonb("ingredients").$type<FranchiseTemplateIngredient[]>().notNull().default([]),
  recipesCsv: text("recipes_csv").notNull().default(""),
  /** Distinct recipes in recipes_csv, saved with it so listing sets never re-reads the CSV. Null on rows saved before this column. */
  recipeCount: integer("recipe_count"),
  version: integer("version").notNull().default(1),
  active: boolean("active").notNull().default(true),
  /** The company whose new ingredients and recipes are added to this set every week. Null = only changed by upload. */
  sourceOrganizationId: uuid("source_organization_id").references(() => organizations.id),
  /** Last weekly check, whether or not it found anything new. */
  syncedAt: ts("synced_at"),
  /** What the last check could not add, for the platform admin. */
  syncNote: text("sync_note"),
  updatedBy: text("updated_by").references(() => user.id),
  createdAt: created(),
  updatedAt: updated(),
});
