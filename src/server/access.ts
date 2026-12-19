import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, locations, memberships } from "@/db/schema";
import { AppError } from "./errors";

export type Role = "owner" | "manager" | "shift_lead" | "employee" | "viewer";

export type Permission =
  | "location:read"
  | "reports:read"
  | "reports:export"
  | "invoice:upload"
  | "invoice:review"
  | "invoice:approve"
  | "invoice:duplicate_override"
  | "sales:import"
  | "sales:approve"
  | "settings:manage"
  | "members:manage"
  | "inventory:manage"
  | "inventory:count"
  | "inventory:approve"
  | "labor:read"
  | "labor:manage"
  | "ops:log"
  | "ops:manage";

const GRANTS: Record<Role, Permission[]> = {
  owner: [
    "location:read", "reports:read", "reports:export", "invoice:upload", "invoice:review", "invoice:approve",
    "invoice:duplicate_override", "sales:import", "sales:approve", "settings:manage", "members:manage",
    "inventory:manage", "inventory:count", "inventory:approve", "labor:read", "labor:manage", "ops:log", "ops:manage",
  ],
  manager: [
    "location:read", "reports:read", "reports:export", "invoice:upload", "invoice:review", "invoice:approve",
    "invoice:duplicate_override", "sales:import", "sales:approve", "settings:manage",
    "inventory:manage", "inventory:count", "inventory:approve", "labor:read", "labor:manage", "ops:log", "ops:manage",
  ],
  shift_lead: ["location:read", "invoice:upload", "inventory:count", "ops:log"],
  employee: ["location:read", "inventory:count", "ops:log"],
  viewer: ["location:read", "reports:read", "reports:export", "labor:read"],
};

const RANK: Record<Role, number> = { owner: 5, manager: 4, viewer: 3, shift_lead: 2, employee: 1 };

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].includes(permission);
}

/** Verified on the server for every request. Never built from client input alone. */
export interface LocationContext {
  userId: string;
  organizationId: string;
  locationId: string;
  role: Role;
}

/**
 * Resolve the caller's role at a location from the memberships table.
 * Location-specific memberships and organization-wide memberships both count;
 * the strongest role wins. Throws 404 (not 403) for locations the user cannot
 * see, so location ids are not confirmed to outsiders.
 */
export async function resolveLocationAccess(db: DbOrTx, userId: string, locationId: string): Promise<LocationContext> {
  if (!/^[0-9a-f-]{36}$/i.test(locationId)) throw new AppError("not_found", "Location not found.");
  const [loc] = await db
    .select({ id: locations.id, organizationId: locations.organizationId })
    .from(locations)
    .where(and(eq(locations.id, locationId), isNull(locations.deletedAt)));
  if (!loc) throw new AppError("not_found", "Location not found.");

  const rows = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.organizationId, loc.organizationId),
        or(eq(memberships.locationId, loc.id), isNull(memberships.locationId)),
      ),
    );
  if (rows.length === 0) throw new AppError("not_found", "Location not found.");
  const role = rows.map((r) => r.role as Role).sort((a, b) => RANK[b] - RANK[a])[0];
  return { userId, organizationId: loc.organizationId, locationId: loc.id, role };
}

export function requirePermission(ctx: LocationContext, permission: Permission): void {
  if (!can(ctx.role, permission)) {
    throw new AppError("forbidden", "Your role does not allow this action. Ask an owner or manager.");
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
