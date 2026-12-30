import { and, eq } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { account, locations, memberships, session, user } from "@/db/schema";
import { normalizePermissions } from "@/domain/permissions";
import { can, LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { logReadings } from "@/server/services/ops";
import { addTeamMember, listTeam, removeTeamMember, resetTeamPassword, saveRoleChecklist, updateTeamMember } from "@/server/services/team";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let other: LocationContext;
let orgId: string;
let mainSt: string;
let elmSt: string;

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner");
  const b = await createUser(db, "Other");
  const org = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli Co", locationName: "Main St", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  orgId = org.organization.id;
  mainSt = org.location.id;
  const [second] = await db.insert(locations).values({ organizationId: orgId, name: "Elm St" }).returning();
  elmSt = second.id;
  owner = await resolveLocationAccess(db, a, mainSt);
  other = await resolveLocationAccess(db, b, orgB.location.id);
});

afterAll(async () => close());

describe("permission checklist rules", () => {
  it("adds what a checked item needs and always allows opening the location", () => {
    expect(normalizePermissions(["invoice:approve", "bogus"])).toEqual(["location:read", "invoice:upload", "invoice:review", "invoice:approve", "invoice:duplicate_override"]);
    expect(normalizePermissions([])).toEqual(["location:read"]);
  });
});

describe("team logins", () => {
  let crewId: string;
  let managerCtx: LocationContext;

  it("creates a login with a temporary password the person must change", async () => {
    const r = await addTeamMember(db, owner, { name: "Casey Crew", email: "Casey@Example.test", role: "employee", locations: [mainSt], permissions: null, password: "" });
    crewId = r.userId;
    expect(r.existingLogin).toBe(false);
    expect(r.temporaryPassword).toHaveLength(12);
    const [u] = await db.select().from(user).where(eq(user.id, crewId));
    expect(u.email).toBe("casey@example.test");
    expect(u.mustChangePassword).toBe(true);
    const [cred] = await db.select().from(account).where(and(eq(account.userId, crewId), eq(account.providerId, "credential")));
    expect(await verifyPassword({ hash: cred.password!, password: r.temporaryPassword! })).toBe(true);

    expect(await code(addTeamMember(db, owner, { name: "Casey again", email: "casey@example.test", role: "employee", locations: [mainSt], permissions: null }))).toBe("conflict");
    expect(await code(addTeamMember(db, owner, { name: "Short", email: "s@example.test", role: "employee", locations: [mainSt], permissions: null, password: "short" }))).toBe("bad_request");
    expect(await code(addTeamMember(db, other, { name: "X", email: "x@example.test", role: "employee", locations: [mainSt], permissions: null }))).toBe("bad_request");
  });

  it("gives team members kitchen tasks but no sales, labor or tips by default", async () => {
    const crew = await resolveLocationAccess(db, crewId, mainSt);
    expect(crew.role).toBe("employee");
    expect(can(crew, "kitchen:temps")).toBe(true);
    for (const p of ["labor:read", "reports:read", "sales:import", "invoice:review", "members:manage"] as const) expect(can(crew, p)).toBe(false);
    expect(await code(resolveLocationAccess(db, crewId, elmSt))).toBe("not_found");
    expect(await code(logReadings(db, crew, 1, [], "CC"))).not.toBe("forbidden");
  });

  it("applies the owner's role checklist to everyone in the role", async () => {
    await saveRoleChecklist(db, owner, "employee", ["kitchen:prep", "labor:manage"]);
    const crew = await resolveLocationAccess(db, crewId, mainSt);
    expect(can(crew, "kitchen:temps")).toBe(false);
    expect(await code(logReadings(db, crew, 1, [], "CC"))).toBe("forbidden");
    expect(can(crew, "labor:read")).toBe(true); // required by labor:manage
    await saveRoleChecklist(db, owner, "employee", ["kitchen:temps", "kitchen:prep"]);
    expect(can(await resolveLocationAccess(db, crewId, mainSt), "labor:read")).toBe(false);
    expect(await code(saveRoleChecklist(db, owner, "owner", []))).toBe("bad_request");
  });

  it("lets one person have their own checklist", async () => {
    await updateTeamMember(db, owner, crewId, { role: "employee", locations: [mainSt, elmSt], permissions: ["kitchen:temps", "inventory:count"] });
    const crew = await resolveLocationAccess(db, crewId, elmSt);
    expect(can(crew, "inventory:count")).toBe(true);
    expect(can(crew, "kitchen:prep")).toBe(false);
    const [m] = (await listTeam(db, owner)).filter((t) => t.userId === crewId);
    expect(m.customPermissions).toEqual(["location:read", "inventory:count", "kitchen:temps"]);
    expect(m.locationIds.sort()).toEqual([mainSt, elmSt].sort());
  });

  it("keeps managers inside their own access", async () => {
    const r = await addTeamMember(db, owner, { name: "Morgan Manager", email: "morgan@example.test", role: "manager", locations: [mainSt], permissions: ["members:manage", "kitchen:temps", "kitchen:prep", "ops:manage", "inventory:count"] });
    managerCtx = await resolveLocationAccess(db, r.userId, mainSt);
    expect(can(managerCtx, "members:manage")).toBe(true);
    expect(can(managerCtx, "labor:read")).toBe(false);

    const base = { email: "new1@example.test", name: "New One", locations: [mainSt] };
    expect(await code(addTeamMember(db, managerCtx, { ...base, role: "manager", permissions: null }))).toBe("forbidden");
    expect(await code(addTeamMember(db, managerCtx, { ...base, role: "employee", permissions: ["labor:read"] }))).toBe("forbidden");
    expect(await code(addTeamMember(db, managerCtx, { ...base, role: "employee", permissions: ["members:manage"] }))).toBe("forbidden");
    expect(await code(addTeamMember(db, managerCtx, { ...base, role: "employee", permissions: null, locations: "all" }))).toBe("forbidden");
    expect(await code(addTeamMember(db, managerCtx, { ...base, role: "employee", permissions: null, locations: [elmSt] }))).toBe("forbidden");
    const ok = await addTeamMember(db, managerCtx, { ...base, role: "employee", permissions: ["kitchen:temps"] });
    expect(ok.temporaryPassword).toBeTruthy();

    // Casey now works at Elm St too, which the manager doesn't.
    expect(await code(updateTeamMember(db, managerCtx, crewId, { role: "employee", locations: [mainSt], permissions: null }))).toBe("forbidden");
    expect(await code(removeTeamMember(db, managerCtx, owner.userId))).toBe("forbidden");
    expect(await code(saveRoleChecklist(db, managerCtx, "employee", []))).toBe("forbidden");
    expect(await code(updateTeamMember(db, managerCtx, managerCtx.userId, { role: "employee", locations: [mainSt], permissions: null }))).toBe("forbidden");
  });

  it("stops anyone without team access", async () => {
    const crew = await resolveLocationAccess(db, crewId, mainSt);
    expect(await code(listTeam(db, crew))).toBe("forbidden");
    expect(await code(addTeamMember(db, crew, { name: "X", email: "x2@example.test", role: "employee", locations: [mainSt], permissions: null }))).toBe("forbidden");
    expect(await listTeam(db, other)).toHaveLength(1);
  });

  it("resets a password and signs the person out", async () => {
    await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, crewId));
    await db.insert(session).values({ id: "s1", token: "t1", userId: crewId, expiresAt: new Date(Date.now() + 86_400_000) });
    const r = await resetTeamPassword(db, owner, crewId, "Synthetic-Pass-123");
    expect(r.temporaryPassword).toBe("Synthetic-Pass-123");
    expect(await db.select().from(session).where(eq(session.userId, crewId))).toHaveLength(0);
    const [u] = await db.select().from(user).where(eq(user.id, crewId));
    expect(u.mustChangePassword).toBe(true);
    expect(await code(resetTeamPassword(db, owner, owner.userId))).toBe("forbidden");
  });

  it("adds an existing OpsPlated login without touching their password", async () => {
    const r = await addTeamMember(db, owner, { name: "Ignored", email: (await db.select().from(user).where(eq(user.id, other.userId)))[0].email, role: "viewer", locations: [mainSt], permissions: null });
    expect(r.existingLogin).toBe(true);
    expect(r.temporaryPassword).toBeNull();
    expect((await resolveLocationAccess(db, other.userId, mainSt)).role).toBe("viewer");
  });

  it("removes access right away", async () => {
    await removeTeamMember(db, owner, crewId);
    expect(await code(resolveLocationAccess(db, crewId, mainSt))).toBe("not_found");
    expect(await db.select().from(memberships).where(eq(memberships.userId, crewId))).toHaveLength(0);
  });
});
