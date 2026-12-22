import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, max } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import type { DbOrTx } from "@/db/client";
import { account, checklistAssignments, locations, memberships, rolePermissions, session, staffMembers, user } from "@/db/schema";
import { CONFIGURABLE_ROLES, normalizePermissions, Permission, Role, ROLE_LABEL, ROLES } from "@/domain/permissions";
import { audit, can, LocationContext, listAccessibleLocations, requirePermission, roleChecklists } from "../access";
import { AppError } from "../errors";

/**
 * Team logins. Owners add people, pick their role and locations, and either use the role's
 * checklist or give the person their own. Managers who have "Add and manage team logins" can do
 * the same for people below manager, and can only hand out access they have themselves.
 *
 * There is no email provider yet, so a new login gets a temporary password that the owner passes
 * on. The person must choose their own password the first time they sign in.
 */

const MANAGER_ASSIGNABLE: Role[] = ["shift_lead", "employee", "viewer"];
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

export function generateTemporaryPassword(length = 12): string {
  let out = "";
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

const passwordSchema = z.string().min(10, "Passwords need at least 10 characters.").max(128);

export const memberInputSchema = z.object({
  role: z.enum(ROLES as [Role, ...Role[]]),
  /** "all" = every location in the organization, now and later. */
  locations: z.union([z.literal("all"), z.array(z.string().uuid()).min(1, "Pick at least one location.")]),
  /** null = use the role's checklist. */
  permissions: z.array(z.string()).nullable(),
});

export const newMemberSchema = memberInputSchema.extend({
  name: z.string().trim().min(1, "Enter their name.").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  password: z.union([passwordSchema, z.literal("")]).optional(),
});

export type MemberInput = z.infer<typeof memberInputSchema>;
export type NewMemberInput = z.infer<typeof newMemberSchema>;

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  role: Role;
  allLocations: boolean;
  locationIds: string[];
  /** Their own checklist, or null when they use the role's. */
  customPermissions: Permission[] | null;
  /** What they can actually do (owners: everything). */
  effective: Permission[] | "all";
  mustChangePassword: boolean;
  lastActive: Date | null;
  isYou: boolean;
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError("bad_request", r.error.issues[0]?.message ?? "Check the form and try again.");
  return r.data;
}

async function orgLocationIds(db: DbOrTx, organizationId: string) {
  const rows = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.organizationId, organizationId), isNull(locations.deletedAt)));
  return rows.map((r) => r.id);
}

export async function listTeamLocations(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "members:manage");
  const rows = await db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.organizationId, ctx.organizationId), isNull(locations.deletedAt)))
    .orderBy(locations.name);
  if (ctx.role === "owner") return rows;
  const mine = new Set((await listAccessibleLocations(db, ctx.userId)).map((l) => l.id));
  return rows.filter((r) => mine.has(r.id));
}

export async function listTeam(db: DbOrTx, ctx: LocationContext): Promise<TeamMember[]> {
  requirePermission(ctx, "members:manage");
  const rows = await db
    .select({ m: memberships, name: user.name, email: user.email, mustChangePassword: user.mustChangePassword })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(eq(memberships.organizationId, ctx.organizationId));
  if (rows.length === 0) return [];
  const userIds = [...new Set(rows.map((r) => r.m.userId))];
  const [checklists, seen] = await Promise.all([
    roleChecklists(db, ctx.organizationId),
    db.select({ userId: session.userId, at: max(session.updatedAt) }).from(session).where(inArray(session.userId, userIds)).groupBy(session.userId),
  ]);
  const lastSeen = new Map(seen.map((s) => [s.userId, s.at]));
  const out: TeamMember[] = [];
  for (const id of userIds) {
    const mine = rows.filter((r) => r.m.userId === id);
    const top = mine.map((r) => r.m.role as Role).sort((a, b) => ROLES.indexOf(a) - ROLES.indexOf(b))[0];
    const custom = mine.find((r) => r.m.permissions)?.m.permissions ?? null;
    out.push({
      userId: id,
      name: mine[0].name,
      email: mine[0].email,
      role: top,
      allLocations: mine.some((r) => r.m.locationId === null),
      locationIds: mine.map((r) => r.m.locationId).filter((l): l is string => Boolean(l)),
      customPermissions: custom ? normalizePermissions(custom) : null,
      effective: top === "owner" ? "all" : custom ? normalizePermissions(custom) : checklists[top as Exclude<Role, "owner">],
      mustChangePassword: mine[0].mustChangePassword,
      lastActive: lastSeen.get(id) ?? null,
      isYou: id === ctx.userId,
    });
  }
  return out.sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.name.localeCompare(b.name));
}

export async function getTeamMember(db: DbOrTx, ctx: LocationContext, userId: string) {
  const m = (await listTeam(db, ctx)).find((t) => t.userId === userId);
  if (!m) throw new AppError("not_found", "That person isn't on your team.");
  return m;
}

/** Checks an actor may give `input` to someone. Returns the membership rows to write. */
async function planMemberships(db: DbOrTx, ctx: LocationContext, input: MemberInput) {
  const orgLocs = await orgLocationIds(db, ctx.organizationId);
  const owner = ctx.role === "owner";
  if (!owner) {
    if (!MANAGER_ASSIGNABLE.includes(input.role)) {
      throw new AppError("forbidden", "Only an owner can add or change owners and managers.");
    }
    if (input.locations === "all") throw new AppError("forbidden", "Only an owner can give access to every location.");
  }
  let locIds: (string | null)[];
  if (input.locations === "all") {
    locIds = [null];
  } else {
    const unique = [...new Set(input.locations)];
    if (unique.some((l) => !orgLocs.includes(l))) throw new AppError("bad_request", "Pick locations from your organization.");
    if (!owner) {
      const mine = new Set((await listAccessibleLocations(db, ctx.userId)).map((l) => l.id));
      if (unique.some((l) => !mine.has(l))) throw new AppError("forbidden", "You can only give access to locations you work at.");
    }
    locIds = unique;
  }
  let permissions: Permission[] | null = null;
  if (input.role !== "owner" && input.permissions) permissions = normalizePermissions(input.permissions);
  if (!owner) {
    const effective = permissions ?? (await roleChecklists(db, ctx.organizationId))[input.role as Exclude<Role, "owner">];
    const extra = effective.filter((p) => !can(ctx, p));
    if (extra.length) {
      throw new AppError("forbidden", "You can only give access you have yourself. Ask an owner to change this person's checklist.");
    }
    if (effective.includes("members:manage")) throw new AppError("forbidden", "Only an owner can let someone manage team logins.");
  }
  return { locIds, permissions };
}

/** Non-owners may only touch people below manager whose access sits inside their own locations. */
async function assertCanEdit(db: DbOrTx, ctx: LocationContext, target: TeamMember) {
  if (target.isYou) throw new AppError("forbidden", "You can't change your own login here. Ask another owner.");
  if (ctx.role === "owner") return;
  if (!MANAGER_ASSIGNABLE.includes(target.role)) throw new AppError("forbidden", "Only an owner can change owners and managers.");
  if (target.allLocations) throw new AppError("forbidden", "Only an owner can change someone who works at every location.");
  const mine = new Set((await listAccessibleLocations(db, ctx.userId)).map((l) => l.id));
  if (target.locationIds.some((l) => !mine.has(l))) throw new AppError("forbidden", "This person works at a location you don't. Ask an owner.");
}

async function writeMemberships(db: DbOrTx, ctx: LocationContext, userId: string, role: Role, plan: Awaited<ReturnType<typeof planMemberships>>) {
  await db.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.organizationId, ctx.organizationId)));
  await db.insert(memberships).values(
    plan.locIds.map((locationId) => ({ userId, organizationId: ctx.organizationId, locationId, role, permissions: plan.permissions })),
  );
}

export async function addTeamMember(db: DbOrTx, ctx: LocationContext, raw: unknown) {
  requirePermission(ctx, "members:manage");
  const input = parse(newMemberSchema, raw);
  const plan = await planMemberships(db, ctx, input);
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(user).where(eq(user.email, input.email));
    let userId: string;
    let temporaryPassword: string | null = null;
    if (existing) {
      const [already] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.userId, existing.id), eq(memberships.organizationId, ctx.organizationId)));
      if (already) throw new AppError("conflict", `${existing.name} is already on your team. Open them in the list to change their access.`);
      userId = existing.id;
    } else {
      userId = randomUUID();
      temporaryPassword = input.password || generateTemporaryPassword();
      await tx.insert(user).values({ id: userId, name: input.name, email: input.email, emailVerified: false, mustChangePassword: true });
      await tx.insert(account).values({
        id: randomUUID(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: await hashPassword(temporaryPassword),
      });
    }
    await writeMemberships(tx, ctx, userId, input.role, plan);
    await audit(tx, ctx, "team.member_added", "user", userId, { role: input.role, locations: input.locations, custom: Boolean(plan.permissions), existingLogin: Boolean(existing) });
    return { userId, temporaryPassword, existingLogin: Boolean(existing), name: existing?.name ?? input.name };
  });
}

export async function updateTeamMember(db: DbOrTx, ctx: LocationContext, userId: string, raw: unknown) {
  requirePermission(ctx, "members:manage");
  const input = parse(memberInputSchema, raw);
  const target = await getTeamMember(db, ctx, userId);
  await assertCanEdit(db, ctx, target);
  const plan = await planMemberships(db, ctx, input);
  await db.transaction(async (tx) => {
    await writeMemberships(tx, ctx, userId, input.role, plan);
    await audit(tx, ctx, "team.member_updated", "user", userId, { from: target.role, role: input.role, locations: input.locations, custom: Boolean(plan.permissions) });
  });
}

export async function removeTeamMember(db: DbOrTx, ctx: LocationContext, userId: string) {
  requirePermission(ctx, "members:manage");
  const target = await getTeamMember(db, ctx, userId);
  await assertCanEdit(db, ctx, target);
  await db.transaction(async (tx) => {
    await tx.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.organizationId, ctx.organizationId)));
    await tx.delete(checklistAssignments).where(and(eq(checklistAssignments.userId, userId), eq(checklistAssignments.organizationId, ctx.organizationId)));
    await tx.update(staffMembers).set({ userId: null }).where(and(eq(staffMembers.userId, userId), eq(staffMembers.organizationId, ctx.organizationId)));
    await audit(tx, ctx, "team.member_removed", "user", userId, { role: target.role });
  });
  return target;
}

/** Give someone a new temporary password and sign them out everywhere. */
export async function resetTeamPassword(db: DbOrTx, ctx: LocationContext, userId: string, password?: string) {
  requirePermission(ctx, "members:manage");
  const target = await getTeamMember(db, ctx, userId);
  await assertCanEdit(db, ctx, target);
  const temporaryPassword = password ? parse(passwordSchema, password) : generateTemporaryPassword();
  const hashed = await hashPassword(temporaryPassword);
  await db.transaction(async (tx) => {
    const [cred] = await tx.select({ id: account.id }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
    if (cred) await tx.update(account).set({ password: hashed, updatedAt: new Date() }).where(eq(account.id, cred.id));
    else await tx.insert(account).values({ id: randomUUID(), accountId: userId, providerId: "credential", userId, password: hashed });
    await tx.update(user).set({ mustChangePassword: true, updatedAt: new Date() }).where(eq(user.id, userId));
    await tx.delete(session).where(eq(session.userId, userId));
    await audit(tx, ctx, "team.password_reset", "user", userId);
  });
  return { temporaryPassword, name: target.name };
}

export async function getRoleChecklists(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "members:manage");
  return roleChecklists(db, ctx.organizationId);
}

/** Owners only: set what everyone in a role can see and do, across the organization. */
export async function saveRoleChecklist(db: DbOrTx, ctx: LocationContext, role: string, raw: readonly unknown[]) {
  if (ctx.role !== "owner") throw new AppError("forbidden", "Only an owner can change what a role can see and do.");
  if (!(CONFIGURABLE_ROLES as string[]).includes(role)) throw new AppError("bad_request", "Pick a role to change.");
  const r = role as Exclude<Role, "owner">;
  const permissions = normalizePermissions(raw);
  await db.transaction(async (tx) => {
    await tx
      .insert(rolePermissions)
      .values({ organizationId: ctx.organizationId, role: r, permissions, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [rolePermissions.organizationId, rolePermissions.role], set: { permissions, updatedBy: ctx.userId, updatedAt: new Date() } });
    await audit(tx, ctx, "team.role_checklist_saved", "role", r, { permissions });
  });
  return { role: ROLE_LABEL[r], permissions };
}

/** Owners only: go back to the built-in checklist for a role. */
export async function resetRoleChecklist(db: DbOrTx, ctx: LocationContext, role: string) {
  if (ctx.role !== "owner") throw new AppError("forbidden", "Only an owner can change what a role can see and do.");
  if (!(CONFIGURABLE_ROLES as string[]).includes(role)) throw new AppError("bad_request", "Pick a role to change.");
  await db.delete(rolePermissions).where(and(eq(rolePermissions.organizationId, ctx.organizationId), eq(rolePermissions.role, role as Exclude<Role, "owner">)));
  await audit(db, ctx, "team.role_checklist_reset", "role", role);
}

export async function clearTemporaryPassword(db: DbOrTx, userId: string) {
  await db.update(user).set({ mustChangePassword: false, updatedAt: new Date() }).where(eq(user.id, userId));
}
