import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { locations, memberships, user } from "@/db/schema";

/**
 * "View as employee": an owner sees the app with someone else's access, without being able to
 * change anything. Owners only, because they already see everything at their locations, so a view
 * can never show more than the owner's own login does.
 */
export interface ViewAs {
  user: { id: string; name: string; email: string };
  /** Where the view works: the person works there and the viewer owns it. By name. */
  locations: { id: string; name: string }[];
}

/**
 * Null unless `viewerId` owns a location where `targetId` works as something other than an owner.
 * The person may also work for another restaurant; those locations are left out.
 */
export async function resolveViewAs(db: DbOrTx, viewerId: string, targetId: string): Promise<ViewAs | null> {
  if (viewerId === targetId) return null;
  const mems = await db.select().from(memberships).where(inArray(memberships.userId, [viewerId, targetId]));
  const owned = mems.filter((m) => m.userId === viewerId && m.role === "owner");
  const theirs = mems.filter((m) => m.userId === targetId);
  if (!owned.length || !theirs.length) return null;
  const locs = await db
    .select({ id: locations.id, name: locations.name, organizationId: locations.organizationId })
    .from(locations)
    .where(and(inArray(locations.organizationId, [...new Set(owned.map((m) => m.organizationId))]), isNull(locations.deletedAt)));
  const covers = (rows: typeof mems, l: (typeof locs)[number]) => rows.some((m) => m.organizationId === l.organizationId && (m.locationId === null || m.locationId === l.id));
  const shared = locs.filter((l) => covers(owned, l) && covers(theirs, l) && !covers(theirs.filter((m) => m.role === "owner"), l));
  if (!shared.length) return null;
  const [target] = await db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.id, targetId));
  if (!target) return null;
  return { user: target, locations: shared.map((l) => ({ id: l.id, name: l.name })).sort((a, b) => a.name.localeCompare(b.name)) };
}
