import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { locations, memberships, staffMembers } from "@/db/schema";
import { can, resolveLocationAccess } from "@/server/access";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { listRoster } from "@/server/services/schedule";
import { addTeamMember, removeTeamMember } from "@/server/services/team";
import { resolveViewAs } from "@/server/services/viewAs";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let ownerId: string, rivalId: string, crewId: string, managerId: string;
let mainSt: string, elmSt: string, rivalLoc: string;

const setup = (organizationName: string, locationName: string) => ({ organizationName, locationName, timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
const names = async (viewer: string, target: string) => (await resolveViewAs(db, viewer, target))?.locations.map((l) => l.name) ?? null;

beforeAll(async () => {
  ({ db, close } = await freshDb());
  ownerId = await createUser(db, "Owner");
  rivalId = await createUser(db, "Rival owner");
  const a = await createOrganizationWithLocation(db, ownerId, setup("Synthetic Deli Co", "Main St"));
  const b = await createOrganizationWithLocation(db, rivalId, setup("Other Tenant", "Rival"));
  mainSt = a.location.id;
  rivalLoc = b.location.id;
  elmSt = (await db.insert(locations).values({ organizationId: a.organization.id, name: "Elm St" }).returning())[0].id;
  const owner = await resolveLocationAccess(db, ownerId, mainSt);
  const crew = { name: "Casey Crew", email: "casey@example.test", role: "employee", locations: [mainSt], permissions: null };
  crewId = (await addTeamMember(db, owner, crew)).userId;
  managerId = (await addTeamMember(db, owner, { ...crew, name: "Morgan", email: "morgan@example.test", role: "manager", permissions: ["members:manage", "ops:manage"] })).userId;
  // Casey also works for the other restaurant, with far more access there.
  await addTeamMember(db, await resolveLocationAccess(db, rivalId, rivalLoc), { ...crew, role: "manager", locations: [rivalLoc] });
});

afterAll(async () => close());

describe("view as employee", () => {
  it("lets an owner view people only at the owner's own locations", async () => {
    expect(await names(ownerId, crewId)).toEqual(["Main St"]);
    expect(await names(rivalId, crewId)).toEqual(["Rival"]);
    expect(await names(rivalId, managerId)).toBeNull();
    expect(await names(ownerId, rivalId)).toBeNull();
  });

  it("is for owners, and not for viewing yourself or another owner", async () => {
    expect(await names(managerId, crewId)).toBeNull();
    expect(await names(crewId, managerId)).toBeNull();
    expect(await names(ownerId, ownerId)).toBeNull();
    const [org] = await db.select().from(locations).where(eq(locations.id, mainSt));
    const partner = await createUser(db, "Partner");
    await db.insert(memberships).values({ userId: partner, organizationId: org.organizationId, locationId: null, role: "owner" });
    expect(await names(ownerId, partner)).toBeNull();
  });

  it("stays inside a one-location owner's location", async () => {
    const [org] = await db.select().from(locations).where(eq(locations.id, mainSt));
    const elmOwner = await createUser(db, "Elm owner");
    await db.insert(memberships).values({ userId: elmOwner, organizationId: org.organizationId, locationId: elmSt, role: "owner" });
    expect(await names(elmOwner, crewId)).toBeNull();
  });

  it("gives the employee's access, with pay left out", async () => {
    const [org] = await db.select().from(locations).where(eq(locations.id, mainSt));
    await db.insert(staffMembers).values({ organizationId: org.organizationId, locationId: mainSt, name: "Riley", hourlyRate: "23.45", jobs: [{ position: "Cook", rate: "24.56" }] });
    const ctx = await resolveLocationAccess(db, crewId, mainSt);
    expect(can(ctx, "labor:read")).toBe(false);
    expect(JSON.stringify(await listRoster(db, ctx))).not.toMatch(/23\.45|24\.56/);
  });

  it("ends when the person is removed from the team", async () => {
    await removeTeamMember(db, await resolveLocationAccess(db, ownerId, mainSt), crewId);
    expect(await names(ownerId, crewId)).toBeNull();
  });
});
