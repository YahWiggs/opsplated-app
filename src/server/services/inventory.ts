import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import {
  countLines,
  countSessions,
  ingredients,
  inventoryMovements,
  invoiceLines,
  invoices,
  locations,
  priceHistory,
  vendorProducts,
  vendors,
} from "@/db/schema";
import { receiptInstant } from "@/domain/calendar";
import { SPEND_CATEGORIES, SpendCategory } from "@/domain/costEngine";
import { LedgerEvent, replay } from "@/domain/inventory/ledger";
import {
  BASE_UNITS,
  BaseUnit,
  costPerBase,
  defaultDisplayUnit,
  dimensionOf,
  IngredientUnits,
  normalizeUnit,
  packBaseQuantity,
  parsePackSize,
  toBase,
} from "@/domain/inventory/units";
import { D, Decimal, parseAmount } from "@/domain/money";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";

/**
 * Ingredient catalog, vendor product mapping and receiving.
 * Receipts enter the inventory ledger when an invoice is posted and its products are
 * mapped to ingredients with a known pack size. Mapping a product later back-posts its
 * receipts, so the ledger is always a replay of approved documents.
 */

type Ingredient = typeof ingredients.$inferSelect;

export function unitsOf(i: Pick<Ingredient, "baseUnit" | "densityGPerMl" | "eachWeightG" | "customUnits">): IngredientUnits {
  return {
    baseUnit: i.baseUnit as BaseUnit,
    densityGPerMl: i.densityGPerMl,
    eachWeightG: i.eachWeightG,
    customUnits: i.customUnits ?? {},
  };
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export interface IngredientInput {
  name: string;
  category: string;
  baseUnit: string;
  displayUnit?: string | null;
  densityGPerMl?: string | null;
  eachWeightG?: string | null;
  customUnits?: Record<string, string>;
  storageArea?: string | null;
  active?: boolean;
}

function cleanIngredient(input: IngredientInput) {
  const name = input.name?.trim();
  if (!name) throw new AppError("bad_request", "Give the ingredient a name.");
  if (name.length > 120) throw new AppError("bad_request", "Ingredient names are limited to 120 characters.");
  if (!(SPEND_CATEGORIES as readonly string[]).includes(input.category)) throw new AppError("bad_request", "Choose a category.");
  if (!(BASE_UNITS as readonly string[]).includes(input.baseUnit)) throw new AppError("bad_request", "Base unit must be g, ml or each.");
  const base = input.baseUnit as BaseUnit;
  const positiveOrNull = (v: string | null | undefined, label: string) => {
    if (v === null || v === undefined || v.trim() === "") return null;
    const d = parseAmount(v);
    if (!d || d.lte(0)) throw new AppError("bad_request", `${label} must be a positive number.`);
    return d.toString();
  };
  const customUnits: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.customUnits ?? {})) {
    const unit = normalizeUnit(k);
    if (!unit) continue;
    if (dimensionOf(unit)) throw new AppError("bad_request", `"${k}" is a standard unit and converts automatically.`);
    const d = parseAmount(v);
    if (!d || d.lte(0)) throw new AppError("bad_request", `Size of "${k}" must be a positive number of ${base}.`);
    customUnits[unit] = d.toString();
  }
  const displayUnit = input.displayUnit?.trim() ? normalizeUnit(input.displayUnit) : defaultDisplayUnit(base);
  const units: IngredientUnits = {
    baseUnit: base,
    densityGPerMl: positiveOrNull(input.densityGPerMl, "Density"),
    eachWeightG: positiveOrNull(input.eachWeightG, "Weight per each"),
    customUnits,
  };
  const probe = toBase(1, displayUnit, units);
  if (!probe.ok) throw new AppError("bad_request", `Display unit: ${probe.error}`);
  return {
    name,
    category: input.category as SpendCategory,
    baseUnit: base,
    displayUnit,
    densityGPerMl: units.densityGPerMl as string | null,
    eachWeightG: units.eachWeightG as string | null,
    customUnits,
    storageArea: input.storageArea?.trim() || null,
    active: input.active ?? true,
  };
}

export async function listIngredients(db: DbOrTx, ctx: LocationContext, opts: { includeInactive?: boolean } = {}) {
  return db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.organizationId, ctx.organizationId), opts.includeInactive ? undefined : eq(ingredients.active, true)))
    .orderBy(asc(ingredients.storageArea), asc(ingredients.name));
}

export async function getIngredient(db: DbOrTx, ctx: LocationContext, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("not_found", "Ingredient not found.");
  const [row] = await db.select().from(ingredients).where(and(eq(ingredients.id, id), eq(ingredients.organizationId, ctx.organizationId)));
  if (!row) throw new AppError("not_found", "Ingredient not found.");
  return row;
}

export async function createIngredient(db: DbOrTx, ctx: LocationContext, input: IngredientInput) {
  requirePermission(ctx, "inventory:manage");
  const v = cleanIngredient(input);
  try {
    const [row] = await db
      .insert(ingredients)
      .values({ ...v, organizationId: ctx.organizationId, createdBy: ctx.userId })
      .returning();
    await audit(db, ctx, "ingredient.created", "ingredient", row.id, { name: row.name });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", `An ingredient called "${v.name}" already exists.`);
    throw e;
  }
}

export async function updateIngredient(db: Db, ctx: LocationContext, id: string, input: IngredientInput) {
  requirePermission(ctx, "inventory:manage");
  const v = cleanIngredient(input);
  return db.transaction(async (tx) => {
    const current = await getIngredient(tx, ctx, id);
    if (current.baseUnit !== v.baseUnit) {
      const [used] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(inventoryMovements)
        .where(eq(inventoryMovements.ingredientId, id));
      const [counted] = await tx.select({ n: sql<number>`count(*)::int` }).from(countLines).where(eq(countLines.ingredientId, id));
      if (used.n > 0 || counted.n > 0)
        throw new AppError("invalid_state", "This ingredient already has stock history, so its base unit cannot change. Create a new ingredient instead.");
    }
    const conversionsChanged =
      String(current.densityGPerMl ?? "") !== String(v.densityGPerMl ?? "") ||
      String(current.eachWeightG ?? "") !== String(v.eachWeightG ?? "") ||
      JSON.stringify(current.customUnits ?? {}) !== JSON.stringify(v.customUnits);
    try {
      const [row] = await tx.update(ingredients).set({ ...v, updatedAt: new Date() }).where(eq(ingredients.id, id)).returning();
      await audit(tx, ctx, "ingredient.updated", "ingredient", id, { before: pick(current), after: pick(row) });
      return { ingredient: row, conversionsChanged };
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError("conflict", `An ingredient called "${v.name}" already exists.`);
      throw e;
    }
  });
}

function pick(i: Ingredient) {
  return { name: i.name, category: i.category, baseUnit: i.baseUnit, densityGPerMl: i.densityGPerMl, eachWeightG: i.eachWeightG, customUnits: i.customUnits, active: i.active };
}

export function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}

// ---------------------------------------------------------------------------
// Vendor product mapping
// ---------------------------------------------------------------------------

export async function listVendorProducts(db: DbOrTx, ctx: LocationContext, opts: { unmappedOnly?: boolean } = {}) {
  const rows = await db
    .select({
      id: vendorProducts.id,
      sku: vendorProducts.sku,
      description: vendorProducts.description,
      category: vendorProducts.category,
      purchaseUnit: vendorProducts.purchaseUnit,
      packQuantity: vendorProducts.packQuantity,
      packUnit: vendorProducts.packUnit,
      baseQuantityPerPack: vendorProducts.baseQuantityPerPack,
      catchWeight: vendorProducts.catchWeight,
      ingredientId: vendorProducts.ingredientId,
      vendorName: vendors.name,
      lastPrice: sql<string | null>`(select ph.unit_price from price_history ph where ph.vendor_product_id = ${vendorProducts.id} order by ph.effective_date desc, ph.created_at desc limit 1)`,
      lastDate: sql<string | null>`(select ph.effective_date::text from price_history ph where ph.vendor_product_id = ${vendorProducts.id} order by ph.effective_date desc limit 1)`,
      lastPackSize: sql<string | null>`(select il.pack_size from invoice_lines il where il.vendor_product_id = ${vendorProducts.id} and il.pack_size is not null order by il.created_at desc limit 1)`,
    })
    .from(vendorProducts)
    .innerJoin(vendors, eq(vendors.id, vendorProducts.vendorId))
    .where(
      and(
        eq(vendorProducts.organizationId, ctx.organizationId),
        opts.unmappedOnly ? isNull(vendorProducts.ingredientId) : undefined,
        opts.unmappedOnly ? inArray(vendorProducts.category, ["food", "beverage"]) : undefined,
      ),
    )
    .orderBy(asc(vendors.name), asc(vendorProducts.description));
  return rows;
}

export interface MappingInput {
  ingredientId: string | null;
  /** Vendor pack notation such as "2/6 LB". Used when perPackQuantity is not given. */
  packSize?: string | null;
  /** Explicit amount in one purchase unit, e.g. 12 with unit "lb". */
  perPackQuantity?: string | null;
  perPackUnit?: string | null;
  catchWeight?: boolean;
}

/** Work out base units per purchase unit for a product and ingredient. */
export function resolvePerPack(input: MappingInput, ing: IngredientUnits): { base: Decimal; packQuantity: string; packUnit: string } {
  if (input.perPackQuantity && input.perPackUnit) {
    const q = parseAmount(input.perPackQuantity);
    if (!q || q.lte(0)) throw new AppError("bad_request", "Amount per case must be a positive number.");
    const r = toBase(q, input.perPackUnit, ing);
    if (!r.ok) throw new AppError("bad_request", r.error);
    return { base: r.value, packQuantity: q.toString(), packUnit: normalizeUnit(input.perPackUnit) };
  }
  const pack = parsePackSize(input.packSize);
  if (!pack) throw new AppError("bad_request", "Enter the amount in one case, for example 12 lb, or a pack size such as 2/6 LB.");
  const r = packBaseQuantity(pack, ing);
  if (!r.ok) throw new AppError("bad_request", r.error);
  return { base: r.value, packQuantity: pack.packCount.times(pack.size).toString(), packUnit: pack.unit };
}

export async function mapVendorProduct(db: Db, ctx: LocationContext, vendorProductId: string, input: MappingInput) {
  requirePermission(ctx, "inventory:manage");
  return db.transaction(async (tx) => {
    const [vp] = await tx
      .select()
      .from(vendorProducts)
      .where(and(eq(vendorProducts.id, vendorProductId), eq(vendorProducts.organizationId, ctx.organizationId)))
      .for("update");
    if (!vp) throw new AppError("not_found", "Product not found.");
    let patch: Partial<typeof vendorProducts.$inferInsert> = {
      ingredientId: null,
      packQuantity: null,
      packUnit: null,
      baseQuantityPerPack: null,
      catchWeight: !!input.catchWeight,
    };
    if (input.ingredientId) {
      const ing = await getIngredient(tx, ctx, input.ingredientId);
      const units = unitsOf(ing);
      if (input.catchWeight) {
        if (ing.baseUnit !== "g" && !ing.densityGPerMl)
          throw new AppError("bad_request", "Catch-weight products must map to an ingredient counted by weight.");
        patch = { ...patch, ingredientId: ing.id, packUnit: input.perPackUnit ? normalizeUnit(input.perPackUnit) : "lb" };
        if (dimensionOf(patch.packUnit!) !== "mass") throw new AppError("bad_request", "Catch weight is billed by weight: use lb, oz, kg or g.");
      } else {
        const per = resolvePerPack(input, units);
        patch = { ...patch, ingredientId: ing.id, packQuantity: per.packQuantity, packUnit: per.packUnit, baseQuantityPerPack: per.base.toString() };
      }
    }
    const [updated] = await tx.update(vendorProducts).set({ ...patch, updatedAt: new Date() }).where(eq(vendorProducts.id, vp.id)).returning();
    const reposted = await repostReceiptsForProduct(tx, ctx, updated);
    await audit(tx, ctx, "vendor_product.mapped", "vendor_product", vp.id, {
      before: { ingredientId: vp.ingredientId, baseQuantityPerPack: vp.baseQuantityPerPack, catchWeight: vp.catchWeight },
      after: { ingredientId: updated.ingredientId, baseQuantityPerPack: updated.baseQuantityPerPack, catchWeight: updated.catchWeight },
      reposted,
    });
    return { product: updated, reposted };
  });
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

type VendorProduct = typeof vendorProducts.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;
type LineRow = typeof invoiceLines.$inferSelect;

export interface ReceiptPlan {
  quantity: Decimal;
  unitCost: Decimal | null;
  type: "receipt" | "return";
  note?: string;
}

/** How much of an ingredient one invoice line puts into (or takes out of) stock. Null means no stock effect. */
export function planReceipt(inv: Pick<InvoiceRow, "isCreditMemo" | "goodsReturned">, line: LineRow, vp: VendorProduct, ing: IngredientUnits): ReceiptPlan | { error: string } | null {
  if (!vp.ingredientId) return null;
  if (inv.isCreditMemo && !inv.goodsReturned) return null; // price credit only
  const total = parseAmount(line.lineTotal);
  if (!total) return { error: "Line total is missing." };
  let base: Decimal;
  let note: string | undefined;
  if (vp.catchWeight) {
    let weight = parseAmount(line.catchWeight);
    if (!weight) {
      const price = parseAmount(line.unitPrice);
      if (!price || price.isZero()) return { error: "Catch-weight line has no weight and no price per pound." };
      weight = total.div(price);
      note = "Weight derived from line total ÷ price per pound.";
    }
    const r = toBase(weight.abs(), vp.packUnit ?? "lb", ing);
    if (!r.ok) return { error: r.error };
    base = r.value.times(total.isNeg() ? -1 : 1);
  } else {
    if (!vp.baseQuantityPerPack) return null;
    const q = parseAmount(line.quantity);
    if (!q) return { error: "Quantity is missing." };
    base = q.times(vp.baseQuantityPerPack);
    if (total.isNeg() && base.gt(0)) base = base.negated();
  }
  if (inv.isCreditMemo) base = base.abs().negated();
  if (base.isZero()) return null;
  const unitCost = costPerBase(total.abs(), base.abs());
  return { quantity: base, unitCost, type: base.isNeg() ? "return" : "receipt", note };
}

function receiptKey(inv: Pick<InvoiceRow, "id" | "version">, lineNumber: number, vp: VendorProduct) {
  return `invoice:${inv.id}:v${inv.version}:line:${lineNumber}:stock:${vp.ingredientId}:${vp.catchWeight ? "cw" : vp.baseQuantityPerPack}`;
}

/** A mapping that was undone and redone gets a fresh key, so the earlier reversal stays paired with its original. */
function uniqueKey(key: string, used: Set<string>) {
  if (!used.has(key)) return key;
  let n = 1;
  while (used.has(`${key}:r${n}`)) n++;
  return `${key}:r${n}`;
}

/**
 * Post stock movements for a posted invoice version. Idempotent: replays insert nothing new.
 * Returns lines that could not be received so the UI can ask for a mapping.
 */
export async function postInvoiceReceipts(tx: DbOrTx, ctx: LocationContext, invoiceId: string) {
  const [inv] = await tx.select().from(invoices).where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, ctx.organizationId)));
  if (!inv || inv.status !== "posted" || !inv.deliveryDate) return { posted: 0, problems: [] as { lineNumber: number; error: string }[] };
  const [loc] = await tx.select().from(locations).where(eq(locations.id, inv.locationId));
  const lines = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.invoiceId, inv.id), eq(invoiceLines.removed, false)));
  const vpIds = [...new Set(lines.flatMap((l) => (l.vendorProductId ? [l.vendorProductId] : [])))];
  if (!vpIds.length) return { posted: 0, problems: [] };
  const vps = await tx.select().from(vendorProducts).where(inArray(vendorProducts.id, vpIds));
  const ingIds = [...new Set(vps.flatMap((v) => (v.ingredientId ? [v.ingredientId] : [])))];
  const ings = ingIds.length ? await tx.select().from(ingredients).where(inArray(ingredients.id, ingIds)) : [];
  const vpById = new Map(vps.map((v) => [v.id, v]));
  const ingById = new Map(ings.map((i) => [i.id, i]));
  const occurredAt = receiptInstant(inv.deliveryDate, loc.timezone, loc.businessDayCutoff);
  // Lines that already have a live (unreversed) stock movement are skipped: posting is idempotent.
  const existing = await tx
    .select({ invoiceLineId: inventoryMovements.invoiceLineId, sourceKey: inventoryMovements.sourceKey, reversed: sql<boolean>`exists (select 1 from inventory_movements r where r.reversal_of_id = "inventory_movements"."id")` })
    .from(inventoryMovements)
    .where(and(inArray(inventoryMovements.invoiceLineId, lines.map((l) => l.id)), sql`${inventoryMovements.type} <> 'reversal'`));
  const liveLines = new Set(existing.filter((e) => !e.reversed).map((e) => e.invoiceLineId));
  const usedKeys = new Set(existing.map((e) => e.sourceKey));
  const rows: (typeof inventoryMovements.$inferInsert)[] = [];
  const problems: { lineNumber: number; error: string }[] = [];
  for (const l of lines) {
    const vp = l.vendorProductId ? vpById.get(l.vendorProductId) : undefined;
    if (!vp?.ingredientId || liveLines.has(l.id)) continue;
    const ing = ingById.get(vp.ingredientId)!;
    const plan = planReceipt(inv, l, vp, unitsOf(ing));
    if (!plan) continue;
    if ("error" in plan) {
      problems.push({ lineNumber: l.lineNumber, error: plan.error });
      continue;
    }
    rows.push({
      organizationId: inv.organizationId,
      locationId: inv.locationId,
      ingredientId: ing.id,
      occurredAt,
      businessDate: inv.deliveryDate,
      type: plan.type,
      quantity: plan.quantity.toString(),
      unitCost: plan.unitCost?.toString() ?? null,
      invoiceLineId: l.id,
      sourceKey: uniqueKey(receiptKey(inv, l.lineNumber, vp), usedKeys),
      note: plan.note ?? null,
      createdBy: ctx.userId,
    });
    if (plan.unitCost && plan.type === "receipt") {
      await tx.update(priceHistory).set({ normalizedUnitCost: plan.unitCost.toString() }).where(eq(priceHistory.invoiceLineId, l.id));
    }
  }
  if (rows.length) await tx.insert(inventoryMovements).values(rows).onConflictDoNothing({ target: inventoryMovements.sourceKey });
  return { posted: rows.length, problems };
}

/** Reverse every live (unreversed) movement whose source key starts with a prefix. */
export async function reverseMovements(tx: DbOrTx, ctx: LocationContext, where: { prefix?: string; invoiceLineIds?: string[] }) {
  const conds = [eq(inventoryMovements.organizationId, ctx.organizationId), sql`${inventoryMovements.type} <> 'reversal'`];
  if (where.prefix) conds.push(sql`${inventoryMovements.sourceKey} like ${where.prefix + "%"}`);
  if (where.invoiceLineIds) {
    if (!where.invoiceLineIds.length) return 0;
    conds.push(inArray(inventoryMovements.invoiceLineId, where.invoiceLineIds));
  }
  const live = await tx
    .select()
    .from(inventoryMovements)
    .where(and(...conds, sql`not exists (select 1 from inventory_movements r where r.reversal_of_id = "inventory_movements"."id")`));
  if (!live.length) return 0;
  await tx
    .insert(inventoryMovements)
    .values(
      live.map((m) => ({
        organizationId: m.organizationId,
        locationId: m.locationId,
        ingredientId: m.ingredientId,
        occurredAt: m.occurredAt,
        businessDate: m.businessDate,
        type: "reversal" as const,
        quantity: D(m.quantity).negated().toString(),
        unitCost: m.unitCost,
        invoiceLineId: m.invoiceLineId,
        sourceKey: `reversal:${m.id}`,
        reversalOfId: m.id,
        createdBy: ctx.userId,
      })),
    )
    .onConflictDoNothing({ target: inventoryMovements.sourceKey });
  return live.length;
}

/** After a mapping change: reverse old receipts for this product and post them again with the new mapping. */
async function repostReceiptsForProduct(tx: DbOrTx, ctx: LocationContext, vp: VendorProduct) {
  const lines = await tx
    .select({ id: invoiceLines.id, invoiceId: invoiceLines.invoiceId })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoiceLines.vendorProductId, vp.id), eq(invoices.status, "posted"), eq(invoiceLines.removed, false)));
  if (!lines.length) return 0;
  // Only reverse movements that do not match the current mapping.
  const live = await tx
    .select({ id: inventoryMovements.id, sourceKey: inventoryMovements.sourceKey, invoiceLineId: inventoryMovements.invoiceLineId })
    .from(inventoryMovements)
    .where(
      and(
        inArray(inventoryMovements.invoiceLineId, lines.map((l) => l.id)),
        sql`${inventoryMovements.type} <> 'reversal'`,
        sql`not exists (select 1 from inventory_movements r where r.reversal_of_id = "inventory_movements"."id")`,
      ),
    );
  const suffix = `:stock:${vp.ingredientId}:${vp.catchWeight ? "cw" : vp.baseQuantityPerPack}`;
  const stale = live.filter((m) => !m.sourceKey.replace(/:r\d+$/, "").endsWith(suffix)).map((m) => m.invoiceLineId!);
  if (stale.length) await reverseMovements(tx, ctx, { invoiceLineIds: stale });
  let posted = 0;
  for (const invoiceId of new Set(lines.map((l) => l.invoiceId))) {
    const r = await postInvoiceReceipts(tx, ctx, invoiceId);
    posted += r.posted;
  }
  return posted;
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

/** Every movement and approved count line for this location, as ledger events. */
export async function loadLedgerEvents(db: DbOrTx, ctx: LocationContext, until?: Date): Promise<LedgerEvent[]> {
  const moves = await db
    .select({
      ingredientId: inventoryMovements.ingredientId,
      at: inventoryMovements.occurredAt,
      type: inventoryMovements.type,
      quantity: inventoryMovements.quantity,
      unitCost: inventoryMovements.unitCost,
      createdAt: inventoryMovements.createdAt,
      id: inventoryMovements.id,
    })
    .from(inventoryMovements)
    .where(and(eq(inventoryMovements.locationId, ctx.locationId), until ? sql`${inventoryMovements.occurredAt} <= ${until.toISOString()}` : undefined));
  const counts = await db
    .select({ ingredientId: countLines.ingredientId, at: countSessions.asOf, quantity: countLines.quantityBase })
    .from(countLines)
    .innerJoin(countSessions, eq(countSessions.id, countLines.sessionId))
    .where(
      and(
        eq(countSessions.locationId, ctx.locationId),
        eq(countSessions.status, "approved"),
        eq(countLines.status, "counted"),
        until ? sql`${countSessions.asOf} <= ${until.toISOString()}` : undefined,
      ),
    );
  return [
    ...moves.map((m) => ({ kind: "movement" as const, ingredientId: m.ingredientId, at: m.at.toISOString(), type: m.type, quantity: m.quantity, unitCost: m.unitCost, seq: `${m.createdAt.toISOString()}|${m.type === "reversal" ? 1 : 0}|${m.id}` })),
    ...counts.map((c) => ({ kind: "count" as const, ingredientId: c.ingredientId, at: c.at.toISOString(), quantity: c.quantity! })),
  ];
}

export async function stockState(db: DbOrTx, ctx: LocationContext, until?: Date) {
  return replay(await loadLedgerEvents(db, ctx, until), until?.toISOString());
}

/** Latest normalized cost per base unit from price history, by ingredient, on or before a date. */
export async function latestPricedCosts(db: DbOrTx, ctx: LocationContext, onOrBefore?: string) {
  const rows = await db
    .select({ ingredientId: vendorProducts.ingredientId, cost: priceHistory.normalizedUnitCost, date: priceHistory.effectiveDate })
    .from(priceHistory)
    .innerJoin(vendorProducts, eq(vendorProducts.id, priceHistory.vendorProductId))
    .where(
      and(
        eq(priceHistory.locationId, ctx.locationId),
        sql`${priceHistory.normalizedUnitCost} is not null`,
        sql`${vendorProducts.ingredientId} is not null`,
        onOrBefore ? sql`${priceHistory.effectiveDate} <= ${onOrBefore}` : undefined,
      ),
    )
    .orderBy(desc(priceHistory.effectiveDate), desc(priceHistory.createdAt));
  const out = new Map<string, string>();
  for (const r of rows) if (r.ingredientId && r.cost && !out.has(r.ingredientId)) out.set(r.ingredientId, r.cost);
  return out;
}
