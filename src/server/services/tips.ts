import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { staffMembers, tipPools, tipShares } from "@/db/schema";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { SplitMethod, splitTips, TipSplitError } from "@/domain/labor/tips";
import { D, parseAmount, ZERO } from "@/domain/money";
import { daysBetweenInclusive } from "@/domain/sales/sales";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";

/**
 * Tip tracker. In-store pools split a day's or week's tips among everyone who
 * worked; catering pools split one order's tip only among the staff on that order.
 */

export type TipPoolKind = "in_store" | "catering";

export interface TipPoolInput {
  kind: TipPoolKind;
  startDate: string;
  endDate?: string | null;
  label?: string | null;
  totalTips: string;
  method: SplitMethod;
  notes?: string | null;
  people: { staffId: string; hours?: string | null; amount?: string | null }[];
}

export async function createTipPool(db: Db, ctx: LocationContext, input: TipPoolInput) {
  requirePermission(ctx, "labor:manage");
  if (input.kind !== "in_store" && input.kind !== "catering") throw new AppError("bad_request", "Pick in-store or catering.");
  if (!["hours", "even", "custom"].includes(input.method)) throw new AppError("bad_request", "Pick how to split the tips.");
  const start = normalizeDate(input.startDate ?? "");
  const end = input.kind === "catering" ? start : normalizeDate(input.endDate || input.startDate || "");
  if (!start || !end) throw new AppError("bad_request", "Enter a valid date.");
  if (end < start) throw new AppError("bad_request", "The end date is before the start date.");
  if (daysBetweenInclusive(start, end) > 62) throw new AppError("bad_request", "A tip split can cover at most two months.");
  const total = parseAmount(input.totalTips);
  if (total === null) throw new AppError("bad_request", "Enter the tip amount.");
  const label = input.label?.trim().slice(0, 120) || null;
  if (input.kind === "catering" && !label) throw new AppError("bad_request", "Name the catering order (customer or order number).");

  const people = input.people.filter((p) => p.staffId);
  for (const p of people) {
    for (const [v, what] of [[p.hours, "Hours"], [p.amount, "Share"]] as const) {
      if (v !== null && v !== undefined && v.trim() !== "" && parseAmount(v) === null) throw new AppError("bad_request", `${what} "${v}" is not a number.`);
    }
  }
  let shares;
  try {
    shares = splitTips(
      total,
      input.method,
      people.map((p) => ({ staffId: p.staffId, hours: p.hours?.trim() ? parseAmount(p.hours) : null, amount: p.amount?.trim() ? parseAmount(p.amount) : null })),
    );
  } catch (e) {
    if (e instanceof TipSplitError) throw new AppError("bad_request", e.message);
    throw e;
  }

  return db.transaction(async (tx) => {
    const staff = await tx
      .select({ id: staffMembers.id })
      .from(staffMembers)
      .where(and(eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId), inArray(staffMembers.id, shares.map((s) => s.staffId))));
    if (staff.length !== shares.length) throw new AppError("bad_request", "Someone on this list is not on this location's staff.");
    const [pool] = await tx
      .insert(tipPools)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        kind: input.kind,
        startDate: start,
        endDate: end,
        label,
        totalTips: total.toFixed(2),
        method: input.method,
        notes: input.notes?.trim().slice(0, 1000) || null,
        createdBy: ctx.userId,
      })
      .returning();
    await tx.insert(tipShares).values(
      shares.map((s) => ({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        poolId: pool.id,
        staffId: s.staffId,
        hours: s.hours?.toString() ?? null,
        amount: s.amount.toFixed(2),
      })),
    );
    await audit(tx, ctx, "tips.pool_created", "tip_pool", pool.id, { kind: input.kind, total: total.toFixed(2), people: shares.length, method: input.method });
    return pool;
  });
}

async function poolRow(db: DbOrTx, ctx: LocationContext, poolId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(poolId)) throw new AppError("not_found", "Tip pool not found.");
  const [pool] = await db
    .select()
    .from(tipPools)
    .where(and(eq(tipPools.id, poolId), eq(tipPools.organizationId, ctx.organizationId), eq(tipPools.locationId, ctx.locationId)));
  if (!pool) throw new AppError("not_found", "Tip pool not found.");
  return pool;
}

export async function getTipPool(db: DbOrTx, ctx: LocationContext, poolId: string) {
  requirePermission(ctx, "labor:read");
  const pool = await poolRow(db, ctx, poolId);
  const shares = await db
    .select({ id: tipShares.id, staffId: tipShares.staffId, name: staffMembers.name, hours: tipShares.hours, amount: tipShares.amount })
    .from(tipShares)
    .innerJoin(staffMembers, eq(staffMembers.id, tipShares.staffId))
    .where(eq(tipShares.poolId, pool.id))
    .orderBy(desc(tipShares.amount), asc(staffMembers.name));
  return { pool, shares };
}

export async function listTipPools(db: DbOrTx, ctx: LocationContext, range: { from: string; to: string }) {
  requirePermission(ctx, "labor:read");
  const pools = await db
    .select()
    .from(tipPools)
    .where(and(eq(tipPools.organizationId, ctx.organizationId), eq(tipPools.locationId, ctx.locationId), lte(tipPools.startDate, range.to), gte(tipPools.endDate, range.from)))
    .orderBy(desc(tipPools.startDate), desc(tipPools.createdAt))
    .limit(500);
  const counts = pools.length
    ? await db.select({ poolId: tipShares.poolId }).from(tipShares).where(inArray(tipShares.poolId, pools.map((p) => p.id)))
    : [];
  return pools.map((p) => ({ ...p, people: counts.filter((c) => c.poolId === p.id).length }));
}

/** Per-person totals for pools that start inside [from, to]. */
export async function tipSummary(db: DbOrTx, ctx: LocationContext, range: { from: string; to: string }) {
  requirePermission(ctx, "labor:read");
  const rows = await db
    .select({ staffId: tipShares.staffId, name: staffMembers.name, kind: tipPools.kind, status: tipPools.status, amount: tipShares.amount, hours: tipShares.hours })
    .from(tipShares)
    .innerJoin(tipPools, eq(tipPools.id, tipShares.poolId))
    .innerJoin(staffMembers, eq(staffMembers.id, tipShares.staffId))
    .where(and(eq(tipPools.organizationId, ctx.organizationId), eq(tipPools.locationId, ctx.locationId), gte(tipPools.startDate, range.from), lte(tipPools.startDate, range.to)));
  const by = new Map<string, { staffId: string; name: string; inStore: typeof ZERO; catering: typeof ZERO; unpaid: typeof ZERO; inStoreHours: typeof ZERO; cateringOrders: number }>();
  for (const r of rows) {
    const cur = by.get(r.staffId) ?? { staffId: r.staffId, name: r.name, inStore: ZERO, catering: ZERO, unpaid: ZERO, inStoreHours: ZERO, cateringOrders: 0 };
    if (r.kind === "in_store") {
      cur.inStore = cur.inStore.plus(r.amount);
      cur.inStoreHours = cur.inStoreHours.plus(r.hours ?? 0);
    } else {
      cur.catering = cur.catering.plus(r.amount);
      cur.cateringOrders++;
    }
    if (r.status === "open") cur.unpaid = cur.unpaid.plus(r.amount);
    by.set(r.staffId, cur);
  }
  const people = [...by.values()]
    .map((p) => ({
      staffId: p.staffId,
      name: p.name,
      inStore: p.inStore.toFixed(2),
      catering: p.catering.toFixed(2),
      total: p.inStore.plus(p.catering).toFixed(2),
      unpaid: p.unpaid.toFixed(2),
      inStoreHours: p.inStoreHours.toFixed(2),
      perHour: p.inStoreHours.gt(0) ? p.inStore.div(p.inStoreHours).toFixed(2) : null,
      cateringOrders: p.cateringOrders,
    }))
    .sort((a, b) => D(b.total).comparedTo(a.total) || a.name.localeCompare(b.name));
  const sumOf = (k: "inStore" | "catering" | "total" | "unpaid") => people.reduce((s, p) => s.plus(p[k]), ZERO).toFixed(2);
  return { people, totals: { inStore: sumOf("inStore"), catering: sumOf("catering"), total: sumOf("total"), unpaid: sumOf("unpaid") } };
}

export async function setTipPoolPaid(db: Db, ctx: LocationContext, poolId: string, paid: boolean) {
  requirePermission(ctx, "labor:manage");
  const pool = await poolRow(db, ctx, poolId);
  const [p] = await db
    .update(tipPools)
    .set(paid ? { status: "paid", paidAt: new Date(), paidBy: ctx.userId, updatedAt: new Date() } : { status: "open", paidAt: null, paidBy: null, updatedAt: new Date() })
    .where(eq(tipPools.id, pool.id))
    .returning();
  await audit(db, ctx, paid ? "tips.pool_paid" : "tips.pool_reopened", "tip_pool", pool.id);
  return p;
}

/** Only unpaid pools can be deleted; a paid pool is a record of money handed out. */
export async function deleteTipPool(db: Db, ctx: LocationContext, poolId: string) {
  requirePermission(ctx, "labor:manage");
  const pool = await poolRow(db, ctx, poolId);
  if (pool.status === "paid") throw new AppError("invalid_state", "This pool is marked paid. Mark it unpaid first if it really was a mistake.");
  await db.transaction(async (tx) => {
    await tx.delete(tipPools).where(and(eq(tipPools.id, pool.id), eq(tipPools.status, "open")));
    await audit(tx, ctx, "tips.pool_deleted", "tip_pool", pool.id, { kind: pool.kind, start: pool.startDate, total: pool.totalTips });
  });
}
