import { and, asc, desc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { countLines, countSessions, ingredients, locations, vendorProducts } from "@/db/schema";
import { businessDate as toBusinessDate, closeOfBusiness } from "@/domain/calendar";
import { totalCount, valueCount } from "@/domain/inventory/ledger";
import { casePackFrom, CasePack, withCaseUnits } from "@/domain/inventory/casePack";
import { toBase } from "@/domain/inventory/units";
import { D, Decimal, parseAmount } from "@/domain/money";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { isUniqueViolation, latestPricedCosts, stockState, unitsOf } from "./inventory";

/**
 * Physical counts. Opening and full counts are inventory boundaries for actual food cost;
 * spot counts verify only the items counted. A blank line is "not counted", never zero.
 */

export type CountType = "opening" | "full" | "spot";

const ID = /^[0-9a-f-]{36}$/i;

async function loadLocation(db: DbOrTx, ctx: LocationContext) {
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  return loc;
}

/** Latest mapped vendor product of each ingredient, with the pack text and description from its invoices. */
async function latestPacks(db: DbOrTx, ctx: LocationContext, ingredientIds?: string[]) {
  if (ingredientIds && !ingredientIds.length) return new Map<string, { base: string; packSize: string | null; description: string | null; purchaseUnit: string | null }>();
  const rows = await db
    .select({
      ingredientId: vendorProducts.ingredientId,
      base: vendorProducts.baseQuantityPerPack,
      description: vendorProducts.description,
      purchaseUnit: vendorProducts.purchaseUnit,
      packSize: sql<string | null>`(select il.pack_size from invoice_lines il where il.vendor_product_id = "vendor_products"."id" and il.pack_size is not null order by il.created_at desc limit 1)`,
    })
    .from(vendorProducts)
    .where(
      and(
        eq(vendorProducts.organizationId, ctx.organizationId),
        ingredientIds ? inArray(vendorProducts.ingredientId, ingredientIds) : sql`${vendorProducts.ingredientId} is not null`,
        sql`${vendorProducts.baseQuantityPerPack} is not null`,
      ),
    )
    .orderBy(desc(vendorProducts.updatedAt));
  const out = new Map<string, { base: string; packSize: string | null; description: string | null; purchaseUnit: string | null }>();
  for (const r of rows)
    if (r.ingredientId && r.base && !out.has(r.ingredientId))
      out.set(r.ingredientId, { base: r.base, packSize: r.packSize, description: r.description, purchaseUnit: r.purchaseUnit });
  return out;
}

/** Base units in one case, from the ingredient's most recently mapped vendor product. */
async function caseSizes(db: DbOrTx, ctx: LocationContext, ingredientIds: string[]) {
  const packs = await latestPacks(db, ctx, ingredientIds);
  return new Map([...packs].map(([id, p]) => [id, p.base]));
}

/**
 * What is in a case of each ingredient (case size, and inner bags or cans when the
 * invoice pack says so, e.g. "4/5 LB"). With caseSizeBase, the case size a count line
 * was started with wins, and inner packs are only shown when they divide that same case.
 */
export async function casePacks(db: DbOrTx, ctx: LocationContext, ingredientIds?: string[], caseSizeBase?: Map<string, string | null>) {
  const packs = await latestPacks(db, ctx, ingredientIds);
  const out = new Map<string, CasePack>();
  const ids = ingredientIds ?? [...packs.keys()];
  for (const id of ids) {
    const p = packs.get(id);
    const snapshot = caseSizeBase?.get(id);
    if (caseSizeBase && !snapshot) continue;
    const base = snapshot ?? p?.base;
    if (!base) continue;
    const sameCase = p && D(p.base).eq(base);
    const cp = casePackFrom(base, sameCase ? p.packSize : null, p?.description, p?.purchaseUnit);
    if (cp) out.set(id, cp);
  }
  return out;
}

export async function createCountSession(
  db: Db,
  ctx: LocationContext,
  input: { type: CountType; businessDate: string; ingredientIds?: string[]; notes?: string | null },
) {
  requirePermission(ctx, "inventory:count");
  if (!["opening", "full", "spot"].includes(input.type)) throw new AppError("bad_request", "Choose a count type.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.businessDate)) throw new AppError("bad_request", "Choose the business date this count closes.");
  const loc = await loadLocation(db, ctx);
  const today = toBusinessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  if (input.businessDate > today) throw new AppError("bad_request", "A count cannot be dated in the future.");
  if (input.type === "spot" && !input.ingredientIds?.length) throw new AppError("bad_request", "Pick the items to spot check.");

  return db.transaction(async (tx) => {
    const all = await tx
      .select()
      .from(ingredients)
      .where(and(eq(ingredients.organizationId, ctx.organizationId), eq(ingredients.active, true)));
    const chosen = input.type === "spot" ? all.filter((i) => input.ingredientIds!.includes(i.id)) : all;
    if (input.type === "spot" && chosen.length !== new Set(input.ingredientIds).size)
      throw new AppError("bad_request", "Some chosen items are not in your ingredient list.");
    if (input.type !== "spot" && chosen.length === 0) throw new AppError("invalid_state", "Add ingredients to your catalog before counting.");
    const [session] = await tx
      .insert(countSessions)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        type: input.type,
        businessDate: input.businessDate,
        asOf: closeOfBusiness(input.businessDate, loc.timezone, loc.businessDayCutoff),
        notes: input.notes?.trim() || null,
        createdBy: ctx.userId,
      })
      .returning();
    const sizes = await caseSizes(tx, ctx, chosen.map((i) => i.id));
    await tx.insert(countLines).values(
      chosen.map((i) => ({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        sessionId: session.id,
        ingredientId: i.id,
        caseSizeBase: sizes.get(i.id) ?? null,
      })),
    );
    await audit(tx, ctx, "count.created", "count_session", session.id, { type: input.type, businessDate: input.businessDate, lines: chosen.length });
    return session;
  });
}

export async function listCountSessions(db: DbOrTx, ctx: LocationContext) {
  return db
    .select({
      s: countSessions,
      counted: sql<number>`(select count(*)::int from count_lines l where l.session_id = ${countSessions.id} and l.status = 'counted')`,
      lines: sql<number>`(select count(*)::int from count_lines l where l.session_id = ${countSessions.id})`,
    })
    .from(countSessions)
    .where(eq(countSessions.locationId, ctx.locationId))
    .orderBy(desc(countSessions.businessDate), desc(countSessions.createdAt));
}

async function getSession(db: DbOrTx, ctx: LocationContext, id: string, lock = false) {
  if (!ID.test(id)) throw new AppError("not_found", "Count not found.");
  const q = db
    .select()
    .from(countSessions)
    .where(and(eq(countSessions.id, id), eq(countSessions.organizationId, ctx.organizationId), eq(countSessions.locationId, ctx.locationId)));
  const [s] = lock ? await q.for("update") : await q;
  if (!s) throw new AppError("not_found", "Count not found.");
  return s;
}

export async function getCountSheet(db: DbOrTx, ctx: LocationContext, sessionId: string) {
  const session = await getSession(db, ctx, sessionId);
  const lines = await db
    .select({ line: countLines, ing: ingredients })
    .from(countLines)
    .innerJoin(ingredients, eq(ingredients.id, countLines.ingredientId))
    .where(eq(countLines.sessionId, session.id))
    .orderBy(asc(ingredients.storageArea), asc(ingredients.name));
  // Previous approved count of each item, for reference on the sheet.
  const prev = await db
    .select({ ingredientId: countLines.ingredientId, quantity: countLines.quantityBase, businessDate: countSessions.businessDate })
    .from(countLines)
    .innerJoin(countSessions, eq(countSessions.id, countLines.sessionId))
    .where(
      and(
        eq(countSessions.locationId, ctx.locationId),
        eq(countSessions.status, "approved"),
        eq(countLines.status, "counted"),
        ne(countSessions.id, session.id),
        lte(countSessions.asOf, session.asOf),
      ),
    )
    .orderBy(desc(countSessions.asOf));
  const previous = new Map<string, { quantity: string; businessDate: string }>();
  for (const p of prev) if (!previous.has(p.ingredientId)) previous.set(p.ingredientId, { quantity: p.quantity!, businessDate: p.businessDate });
  return { session, lines, previous };
}

export interface CountEntryInput {
  ingredientId: string;
  cases?: string | null;
  partialQuantity?: string | null;
  partialUnit?: string | null;
  tare?: string | null;
  manualUnitCost?: string | null;
}

function numOrNull(v: string | null | undefined, label: string): string | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const d = parseAmount(v);
  if (!d) throw new AppError("bad_request", `${label} must be a number.`);
  return d.toString();
}

/**
 * Save count entries on a draft. Each line is saved on its own, so two people can count
 * different storage areas at the same time without overwriting each other.
 */
export async function saveCountEntries(db: Db, ctx: LocationContext, sessionId: string, entries: CountEntryInput[]) {
  requirePermission(ctx, "inventory:count");
  if (entries.length > 2000) throw new AppError("bad_request", "Too many lines in one save.");
  return db.transaction(async (tx) => {
    const session = await getSession(tx, ctx, sessionId);
    if (session.status !== "draft") throw new AppError("invalid_state", "This count is closed. Start a new count to make changes.");
    const ids = [...new Set(entries.map((e) => e.ingredientId))].filter((id) => ID.test(id));
    if (ids.length !== entries.length) throw new AppError("bad_request", "Each item can appear once per save.");
    const ings = ids.length
      ? await tx.select().from(ingredients).where(and(eq(ingredients.organizationId, ctx.organizationId), inArray(ingredients.id, ids)))
      : [];
    const byId = new Map(ings.map((i) => [i.id, i]));
    const existing = await tx.select().from(countLines).where(and(eq(countLines.sessionId, session.id), inArray(countLines.ingredientId, ids)));
    const lineBy = new Map(existing.map((l) => [l.ingredientId, l]));
    const sizes = await caseSizes(tx, ctx, ids.filter((id) => !lineBy.has(id)));
    const packs = await casePacks(tx, ctx, ids, new Map(ids.map((id) => [id, lineBy.get(id)?.caseSizeBase ?? sizes.get(id) ?? null])));
    const errors: { ingredientId: string; error: string }[] = [];
    let saved = 0;
    for (const e of entries) {
      const ing = byId.get(e.ingredientId);
      if (!ing) {
        errors.push({ ingredientId: e.ingredientId, error: "Unknown item." });
        continue;
      }
      let cases: string | null, partial: string | null, tare: string | null, manual: string | null;
      try {
        cases = numOrNull(e.cases, "Cases");
        partial = numOrNull(e.partialQuantity, "Amount");
        tare = numOrNull(e.tare, "Tare");
        manual = numOrNull(e.manualUnitCost, "Cost");
      } catch (err) {
        errors.push({ ingredientId: ing.id, error: (err as Error).message });
        continue;
      }
      if (manual !== null && D(manual).lt(0)) {
        errors.push({ ingredientId: ing.id, error: "Cost cannot be negative." });
        continue;
      }
      const line = lineBy.get(ing.id);
      const caseSizeBase = line?.caseSizeBase ?? sizes.get(ing.id) ?? null;
      const partialUnit = e.partialUnit?.trim() || ing.displayUnit || ing.baseUnit;
      const total = totalCount({ cases, caseSizeBase, partialQuantity: partial, partialUnit, tare }, withCaseUnits(unitsOf(ing), packs.get(ing.id) ?? null));
      if (total.status === "error") {
        errors.push({ ingredientId: ing.id, error: total.error });
        continue;
      }
      const values = {
        cases,
        partialQuantity: partial,
        partialUnit,
        tare,
        manualUnitCost: manual,
        status: total.status,
        quantityBase: total.status === "counted" ? total.quantity.toString() : null,
        countedBy: ctx.userId,
        updatedAt: new Date(),
      };
      if (line) {
        await tx.update(countLines).set(values).where(eq(countLines.id, line.id));
      } else {
        await tx
          .insert(countLines)
          .values({ ...values, organizationId: ctx.organizationId, locationId: ctx.locationId, sessionId: session.id, ingredientId: ing.id, caseSizeBase })
          .onConflictDoUpdate({ target: [countLines.sessionId, countLines.ingredientId], set: values });
      }
      saved++;
    }
    return { saved, errors };
  });
}

export interface ApprovalSummary {
  complete: boolean;
  totalValue: string;
  valuation: Record<string, string>;
  missingCount: { id: string; name: string }[];
  missingCost: { id: string; name: string }[];
}

/**
 * Approve a count: snapshot each line's unit cost and value. Opening and full counts are
 * marked complete only when every active in-scope ingredient was counted and costed.
 */
export async function approveCount(db: Db, ctx: LocationContext, sessionId: string, opts: { expectedVersion: number }) {
  requirePermission(ctx, "inventory:approve");
  try {
    return await db.transaction(async (tx) => {
      const session = await getSession(tx, ctx, sessionId, true);
      if (session.status === "approved") return { session, summary: null };
      if (session.status !== "draft") throw new AppError("invalid_state", "This count was voided.");
      if (session.version !== opts.expectedVersion) throw new AppError("conflict", "This count changed since you opened it. Reload and check again.");
      const loc = await loadLocation(tx, ctx);
      const scope = new Set(loc.cogsCategories);

      const lines = await tx
        .select({ line: countLines, ing: ingredients })
        .from(countLines)
        .innerJoin(ingredients, eq(ingredients.id, countLines.ingredientId))
        .where(eq(countLines.sessionId, session.id));
      const counted = lines.filter((l) => l.line.status === "counted");
      if (counted.length === 0) throw new AppError("invalid_state", "Nothing has been counted yet.");

      // Cost policy: moving weighted-average cost from the ledger at the count's as-of time,
      // then the latest invoice price, then a manager-entered cost.
      const state = await stockState(tx, ctx, session.asOf);
      const priced = await latestPricedCosts(tx, ctx, session.businessDate);
      const costed: { id: string; name: string; category: string; quantity: Decimal | null; unitCost: Decimal | null; source: string | null }[] = [];
      for (const { line, ing } of lines) {
        if (line.status !== "counted") {
          costed.push({ id: ing.id, name: ing.name, category: ing.category, quantity: null, unitCost: null, source: null });
          continue;
        }
        const qty = D(line.quantityBase!);
        let unitCost: Decimal | null = null;
        let source: string | null = null;
        const wac = state.get(ing.id)?.unitCost;
        if (wac) [unitCost, source] = [wac, "average"];
        else if (priced.get(ing.id)) [unitCost, source] = [D(priced.get(ing.id)!), "last_invoice"];
        else if (line.manualUnitCost !== null) {
          const per = toBase(1, ing.displayUnit ?? ing.baseUnit, unitsOf(ing));
          if (per.ok && per.value.gt(0)) [unitCost, source] = [D(line.manualUnitCost).div(per.value), "manual"];
        }
        costed.push({ id: ing.id, name: ing.name, category: ing.category, quantity: qty, unitCost, source });
        await tx
          .update(countLines)
          .set({
            unitCost: unitCost?.toString() ?? null,
            costSource: source,
            value: unitCost ? qty.times(unitCost).toDecimalPlaces(4).toString() : null,
            updatedAt: new Date(),
          })
          .where(eq(countLines.id, line.id));
      }

      const v = valueCount(costed.map((c) => ({ ingredientId: c.id, category: c.category, quantity: c.quantity, unitCost: c.unitCost })));
      const nameOf = new Map(costed.map((c) => [c.id, c.name]));
      // Active in-scope ingredients with no line on this count at all (added after it started).
      const onSheet = new Set(lines.map((l) => l.ing.id));
      const notOnSheet = await tx
        .select({ id: ingredients.id, name: ingredients.name, category: ingredients.category })
        .from(ingredients)
        .where(and(eq(ingredients.organizationId, ctx.organizationId), eq(ingredients.active, true), lte(ingredients.createdAt, session.asOf)));
      const missingCount = [
        ...v.missingCount.map((id) => ({ id, name: nameOf.get(id)! })),
        ...(session.type === "spot" ? [] : notOnSheet.filter((i) => !onSheet.has(i.id)).map((i) => ({ id: i.id, name: i.name }))),
      ];
      const inScope = (id: string) => {
        const c = costed.find((x) => x.id === id) ?? notOnSheet.find((x) => x.id === id);
        return c ? scope.has(c.category) : false;
      };
      const missingCost = v.missingCost.map((id) => ({ id, name: nameOf.get(id)! }));
      const complete =
        session.type !== "spot" &&
        !missingCount.some((m) => inScope(m.id)) &&
        !missingCost.some((m) => inScope(m.id));
      const valuation = Object.fromEntries(Object.entries(v.byCategory).map(([k, d]) => [k, d.toDecimalPlaces(4).toString()]));

      const [approved] = await tx
        .update(countSessions)
        .set({
          status: "approved",
          complete,
          valuation,
          totalValue: v.total.toDecimalPlaces(4).toString(),
          missingCount: missingCount.length,
          missingCost: missingCost.length,
          approvedBy: ctx.userId,
          approvedAt: new Date(),
          version: session.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(countSessions.id, session.id))
        .returning();
      const summary: ApprovalSummary = { complete, totalValue: v.total.toFixed(2), valuation, missingCount, missingCost };
      await audit(tx, ctx, "count.approved", "count_session", session.id, { type: session.type, businessDate: session.businessDate, complete, totalValue: summary.totalValue, missingCount: missingCount.length, missingCost: missingCost.length });
      return { session: approved, summary };
    });
  } catch (e) {
    if (isUniqueViolation(e))
      throw new AppError("conflict", "There is already an approved full count for this date. Void it first if this count replaces it.");
    throw e;
  }
}

/** Void a count. Its lines are kept for the audit trail but no longer count as stock or as a boundary. */
export async function voidCount(db: Db, ctx: LocationContext, sessionId: string, reason: string) {
  requirePermission(ctx, "inventory:approve");
  if (!reason?.trim() || reason.trim().length < 5) throw new AppError("bad_request", "Give a reason for voiding this count.");
  return db.transaction(async (tx) => {
    const session = await getSession(tx, ctx, sessionId, true);
    if (session.status === "voided") return session;
    const [row] = await tx
      .update(countSessions)
      .set({ status: "voided", version: session.version + 1, updatedAt: new Date() })
      .where(eq(countSessions.id, session.id))
      .returning();
    await audit(tx, ctx, "count.voided", "count_session", session.id, { reason: reason.trim(), wasStatus: session.status });
    return row;
  });
}
