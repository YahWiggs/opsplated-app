import { and, asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { staffMembers } from "@/db/schema";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";

/** The location's staff roster. Filled from approved labor files and by hand. */

export async function listStaff(db: DbOrTx, ctx: LocationContext, opts: { includeInactive?: boolean } = {}) {
  requirePermission(ctx, "labor:read");
  const where = [eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)];
  if (!opts.includeInactive) where.push(eq(staffMembers.active, true));
  return db.select().from(staffMembers).where(and(...where)).orderBy(asc(sql`lower(${staffMembers.name})`));
}

function cleanName(raw: string) {
  const name = raw.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 120) throw new AppError("bad_request", "Enter a name between 2 and 120 characters.");
  return name;
}

export async function addStaff(db: DbOrTx, ctx: LocationContext, input: { name: string; jobTitle?: string | null }) {
  requirePermission(ctx, "labor:manage");
  const name = cleanName(input.name);
  const [existing] = await db
    .select()
    .from(staffMembers)
    .where(and(eq(staffMembers.locationId, ctx.locationId), sql`lower(${staffMembers.name}) = lower(${name})`));
  if (existing) {
    if (!existing.active) {
      const [s] = await db.update(staffMembers).set({ active: true, updatedAt: new Date() }).where(eq(staffMembers.id, existing.id)).returning();
      return s;
    }
    throw new AppError("duplicate", `${existing.name} is already on the staff list.`);
  }
  const [s] = await db
    .insert(staffMembers)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, name, jobTitle: input.jobTitle?.trim() || null })
    .returning();
  await audit(db, ctx, "staff.added", "staff_member", s.id, { name });
  return s;
}

export async function setStaffActive(db: DbOrTx, ctx: LocationContext, staffId: string, active: boolean) {
  requirePermission(ctx, "labor:manage");
  if (!/^[0-9a-f-]{36}$/i.test(staffId)) throw new AppError("not_found", "Staff member not found.");
  const [s] = await db
    .update(staffMembers)
    .set({ active, updatedAt: new Date() })
    .where(and(eq(staffMembers.id, staffId), eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)))
    .returning();
  if (!s) throw new AppError("not_found", "Staff member not found.");
  return s;
}

/** Find or create staff by name (case-insensitive). Returns lower(name) → id. Reactivates anyone who appears in new labor. */
export async function ensureStaff(tx: DbOrTx, ctx: LocationContext, people: { name: string; jobTitle: string | null }[]) {
  const byKey = new Map<string, { name: string; jobTitle: string | null }>();
  for (const p of people) {
    const name = p.name.replace(/\s+/g, " ").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, { name, jobTitle: p.jobTitle });
  }
  const ids = new Map<string, string>();
  if (!byKey.size) return ids;
  for (const [, p] of byKey) {
    await tx
      .insert(staffMembers)
      .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, name: p.name, jobTitle: p.jobTitle })
      .onConflictDoNothing();
  }
  const rows = await tx.select().from(staffMembers).where(and(eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)));
  for (const r of rows) {
    const key = r.name.toLowerCase();
    if (!byKey.has(key)) continue;
    ids.set(key, r.id);
    if (!r.active) await tx.update(staffMembers).set({ active: true, updatedAt: new Date() }).where(eq(staffMembers.id, r.id));
  }
  return ids;
}
