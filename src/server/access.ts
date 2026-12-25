import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, locations, memberships, rolePermissions } from "@/db/schema";
import { CONFIGURABLE_ROLES, DEFAULT_GRANTS, normalizePermissions, Permission, Role, ROLE_RANK } from "@/domain/permissions";
import { AppError } from "./errors";

export type { Permission, Role } from "@/domain/permissions";

/** Anything that carries a role and, optionally, the permissions resolved for it. */
export interface PermissionSubject {
  role: Role;
  /** Resolved checklist. Undefined = the role's built-in defaults (owners never need one). */
  permissions?: readonly Permission[];
}

export function can(subject: PermissionSubject, permission: Permission): boolean {
  if (subject.role === "owner") return true;
  if (permission === "location:read") return true;
  const list = subject.permissions ?? normalizePermissions(DEFAULT_GRANTS[subject.role]);
  return list.includes(permission);
}

export function canAny(subject: PermissionSubject, ...permissions: Permission[]): boolean {
  return permissions.some((p) => can(subject, p));
}

/** Verified on the server for every request. Never built from client input alone. */
export interface LocationContext extends PermissionSubject {
  userId: string;
  organizationId: string;
  locationId: string;
}

/** The organization's saved checklist for each role, falling back to the defaults. */
export async function roleChecklists(db: DbOrTx, organizationId: string): Promise<Record<Exclude<Role, "owner">, Permission[]>> {
  const rows = await db.select().from(rolePermissions).where(eq(rolePermissions.organizationId, organizationId));
  const out = {} as Record<Exclude<Role, "owner">, Permission[]>;
  for (const r of CONFIGURABLE_ROLES) {
    const row = rows.find((x) => x.role === r);
    out[r] = normalizePermissions(row ? row.permissions : DEFAULT_GRANTS[r]);
  }
  return out;
}

/**
 * Resolve the caller's role and permissions at a location from the memberships table.
 * Location-specific and organization-wide memberships both count: the strongest role is shown,
 * and the permissions of every matching membership are combined. Throws 404 (not 403) for
 * locations the user cannot see, so location ids are not confirmed to outsiders.
 */
export async function resolveLocationAccess(db: DbOrTx, userId: string, locationId: string): Promise<LocationContext> {
  if (!/^[0-9a-f-]{36}$/i.test(locationId)) throw new AppError("not_found", "Location not found.");
  const [loc] = await db
    .select({ id: locations.id, organizationId: locations.organizationId })
    .from(locations)
    .where(and(eq(locations.id, locationId), isNull(locations.deletedAt)));
  if (!loc) throw new AppError("not_found", "Location not found.");

  const rows = await db
    .select({ role: memberships.role, permissions: memberships.permissions })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.organizationId, loc.organizationId),
        or(eq(memberships.locationId, loc.id), isNull(memberships.locationId)),
      ),
    );
  if (rows.length === 0) throw new AppError("not_found", "Location not found.");
  const role = rows.map((r) => r.role as Role).sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0];
  const base = { userId, organizationId: loc.organizationId, locationId: loc.id, role };
  if (role === "owner") return base;

  const checklists = await roleChecklists(db, loc.organizationId);
  const union = new Set<Permission>();
  for (const r of rows) {
    const list = r.permissions ? normalizePermissions(r.permissions) : checklists[r.role as Exclude<Role, "owner">];
    for (const p of list) union.add(p);
  }
  return { ...base, permissions: normalizePermissions([...union]) };
}

export function requirePermission(ctx: LocationContext, permission: Permission): void {
  if (!can(ctx, permission)) {
    throw new AppError("forbidden", "Your login doesn't include this. Ask an owner or manager to turn it on for you.");
  }
}

export function requireAnyPermission(ctx: LocationContext, ...permissions: Permission[]): void {
  if (!canAny(ctx, ...permissions)) {
    throw new AppError("forbidden", "Your login doesn't include this. Ask an owner or manager to turn it on for you.");
  }
}

export async function requireLocation(db: DbOrTx, userId: string, locationId: string, permission: Permission) {
  const ctx = await resolveLocationAccess(db, userId, locationId);
  requirePermission(ctx, permission);
  return ctx;
}

/** Locations the user can open, for the location switcher. */
export async function listAccessibleLocations(db: DbOrTx, userId: string) {
  const mems = await db.select().from(memberships).where(eq(memberships.userId, userId));
  if (mems.length === 0) return [];
  const all = await db.select().from(locations).where(isNull(locations.deletedAt));
  return all
    .filter((l) => mems.some((m) => m.organizationId === l.organizationId && (m.locationId === null || m.locationId === l.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function audit(
  db: DbOrTx,
  ctx: LocationContext,
  action: string,
  entityType: string,
  entityId: string,
  data?: Record<string, unknown>,
) {
  await db.insert(auditEvents).values({
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    actorUserId: ctx.userId,
    action,
    entityType,
    entityId,
    data: data ?? null,
  });
}
