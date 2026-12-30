import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { checklistAssignments, checklists, memberships, staffMembers, user } from "@/db/schema";
import { normalizePermissions, Role } from "@/domain/permissions";
import { sameName } from "@/domain/schedule";
import { audit, can, LocationContext, requirePermission, roleChecklists } from "../access";
import { AppError } from "../errors";
import { owned } from "./ops";

/**
 * Assigning cleaning and stocking checklists to one person's login. It's optional: someone with
 * nothing assigned sees every checklist and picks by shift and position. People who run the
 * kitchen (ops:manage) are never locked out of a list, whatever is assigned to them.
 */

/** The checklists assigned to a login at this location. Null when nothing is assigned. */
export async function assignedChecklistIds(db: DbOrTx, ctx: LocationContext, userId = ctx.userId): Promise<Set<string> | null> {
  const rows = await db
    .select({ id: checklistAssignments.checklistId })
    .from(checklistAssignments)
    .where(and(eq(checklistAssignments.locationId, ctx.locationId), eq(checklistAssignments.userId, userId)));
  return rows.length ? new Set(rows.map((r) => r.id)) : null;
}

/** Narrow lists to the ones the signed-in person was assigned, when they're limited to those. */
export async function onlyAssigned<T extends { list: { id: string } }>(db: DbOrTx, ctx: LocationContext, lists: T[]): Promise<T[]> {
  if (can(ctx, "ops:manage")) return lists;
  const mine = await assignedChecklistIds(db, ctx);
  return mine ? lists.filter((l) => mine.has(l.list.id)) : lists;
}

export interface ChecklistLogin {
  userId: string;
  name: string;
  email: string;
  /** False when their permissions leave out the Checklists page, so assigning wouldn't show them anything. */
  seesChecklists: boolean;
  /** Runs the kitchen, so they can still open every checklist. */
  runsKitchen: boolean;
  assigned: string[];
}

/** Everyone who can sign in at this location, with the checklists assigned to them. */
export async function checklistLogins(db: DbOrTx, ctx: LocationContext): Promise<ChecklistLogin[]> {
  requirePermission(ctx, "ops:manage");
  const [rows, roles, assigned] = await Promise.all([
    db
      .select({ userId: user.id, name: user.name, email: user.email, role: memberships.role, permissions: memberships.permissions })
      .from(memberships)
      .innerJoin(user, eq(user.id, memberships.userId))
      .where(and(eq(memberships.organizationId, ctx.organizationId), or(eq(memberships.locationId, ctx.locationId), isNull(memberships.locationId)))),
    roleChecklists(db, ctx.organizationId),
    db.select().from(checklistAssignments).where(eq(checklistAssignments.locationId, ctx.locationId)),
  ]);
  const out = new Map<string, ChecklistLogin>();
  for (const r of rows) {
    const role = r.role as Role;
    const permissions = role === "owner" ? undefined : r.permissions ? normalizePermissions(r.permissions) : roles[role];
    const runsKitchen = can({ role, permissions }, "ops:manage");
    const seesChecklists = runsKitchen || can({ role, permissions }, "kitchen:checklists");
    const prev = out.get(r.userId);
    out.set(r.userId, {
      userId: r.userId,
      name: r.name,
      email: r.email,
      seesChecklists: seesChecklists || !!prev?.seesChecklists,
      runsKitchen: runsKitchen || !!prev?.runsKitchen,
      assigned: assigned.filter((a) => a.userId === r.userId).map((a) => a.checklistId),
    });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The checklists a manager can assign: active ones, plus hidden ones so saving doesn't silently drop them. */
export async function assignableChecklists(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "ops:manage");
  return db
    .select({ id: checklists.id, name: checklists.name, shift: checklists.shift, active: checklists.active })
    .from(checklists)
    .where(eq(checklists.locationId, ctx.locationId))
    .orderBy(checklists.sortOrder, checklists.name);
}

/** Set the checklists one login sees. An empty list goes back to showing them all. */
export async function assignChecklists(db: DbOrTx, ctx: LocationContext, userId: string, checklistIds: string[]) {
  requirePermission(ctx, "ops:manage");
  const login = (await checklistLogins(db, ctx)).find((l) => l.userId === userId);
  if (!login) throw new AppError("not_found", "That login can't open this location. Check it on the Team page.");
  const ids = [...new Set(checklistIds)];
  const known = new Set((await assignableChecklists(db, ctx)).map((c) => c.id));
  if (ids.some((id) => !known.has(id))) throw new AppError("bad_request", "One of those checklists is gone. Refresh the page and try again.");
  await db.transaction(async (tx) => {
    await clearAssignments(tx, ctx, userId);
    if (ids.length) {
      await tx.insert(checklistAssignments).values(ids.map((checklistId) => ({ organizationId: ctx.organizationId, locationId: ctx.locationId, checklistId, userId })));
    }
    await audit(tx, ctx, "checklists.assigned", "user", userId, { checklistIds: ids });
  });
  return login;
}

async function clearAssignments(db: DbOrTx, ctx: LocationContext, userId: string) {
  await db.delete(checklistAssignments).where(and(eq(checklistAssignments.locationId, ctx.locationId), eq(checklistAssignments.userId, userId)));
}

/**
 * The logins an employee on the schedule could be, and which one is theirs. Until a manager saves
 * a match, one with the same email or name is suggested, or the same first name when only one login
 * and one employee have it. Logins matched to someone else are left out.
 */
export async function employeeLogins(db: DbOrTx, ctx: LocationContext, staff: StaffLogin) {
  return (await rosterLogins(db, ctx))(staff);
}

type StaffLogin = { id: string; name: string; email: string | null; userId: string | null };

/** The same for a whole roster: loads the logins once and answers per employee. */
export async function rosterLogins(db: DbOrTx, ctx: LocationContext) {
  const roster = await db
    .select({ id: staffMembers.id, name: staffMembers.name, userId: staffMembers.userId, active: staffMembers.active })
    .from(staffMembers)
    .where(eq(staffMembers.locationId, ctx.locationId));
  const all = await checklistLogins(db, ctx);
  const first = (name: string) => name.trim().split(/\s+/)[0];
  return (staff: StaffLogin) => {
    const others = roster.filter((t) => t.id !== staff.id);
    const logins = all.filter((l) => !others.some((t) => t.userId === l.userId));
    const linked = logins.find((l) => l.userId === staff.userId);
    if (linked) return { logins, selected: linked.userId, suggested: false };
    const email = staff.email?.trim().toLowerCase();
    const byEmail = email ? logins.filter((l) => l.email.toLowerCase() === email) : [];
    const byName = logins.filter((l) => sameName(l.name, staff.name));
    const onlyOne = !others.some((t) => t.active && sameName(first(t.name), first(staff.name)));
    const byFirst = onlyOne ? logins.filter((l) => sameName(first(l.name), first(staff.name))) : [];
    const matches = byEmail.length ? byEmail : byName.length ? byName : byFirst;
    return matches.length === 1 ? { logins, selected: matches[0].userId, suggested: true } : { logins, selected: null, suggested: false };
  };
}

/** Match an employee to their login and leave that login's checklists as they are. */
export async function linkEmployeeLogin(db: DbOrTx, ctx: LocationContext, staffId: string, userId: string) {
  const assigned = await assignedChecklistIds(db, ctx, userId);
  return (await assignEmployeeChecklists(db, ctx, staffId, userId, [...(assigned ?? [])]))!;
}

/**
 * Match an employee to their login and set that login's checklists. Changing the match clears what
 * was assigned to the old login, so a wrong pick doesn't leave someone else limited.
 */
export async function assignEmployeeChecklists(db: DbOrTx, ctx: LocationContext, staffId: string, userId: string | null, checklistIds: string[]) {
  requirePermission(ctx, "ops:manage");
  const staff = await owned(db, staffMembers, staffId, ctx, "Employee");
  if (userId) {
    const [other] = await db
      .select({ name: staffMembers.name })
      .from(staffMembers)
      .where(and(eq(staffMembers.locationId, ctx.locationId), eq(staffMembers.userId, userId)));
    if (other && staff.userId !== userId) throw new AppError("conflict", `That login is already matched to ${other.name}.`);
  }
  return db.transaction(async (tx) => {
    if (staff.userId && staff.userId !== userId) await clearAssignments(tx, ctx, staff.userId);
    await tx.update(staffMembers).set({ userId, updatedAt: new Date() }).where(eq(staffMembers.id, staffId));
    return userId ? assignChecklists(tx, ctx, userId, checklistIds) : null;
  });
}

/** Names of the people each checklist is assigned to, for the manager's views. */
export async function assigneesByChecklist(db: DbOrTx, ctx: LocationContext): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const l of await checklistLogins(db, ctx)) for (const id of l.assigned) out.set(id, [...(out.get(id) ?? []), l.name]);
  return out;
}
