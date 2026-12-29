import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { checklistCompletions, locations, staffMembers } from "@/db/schema";
import { startOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { assignChecklists, assignEmployeeChecklists, assignedChecklistIds, assigneesByChecklist, checklistLogins, employeeLogins, onlyAssigned } from "@/server/services/checklistAssignments";
import { checklistDay, kitchenAlerts, saveChecklist, setTaskDone } from "@/server/services/kitchen";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { locationToday } from "@/server/services/ops";
import { saveStaffProfile } from "@/server/services/schedule";
import { addTeamMember, removeTeamMember } from "@/server/services/team";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let other: LocationContext;
let casey: LocationContext;
let sam: LocationContext;
let today: string;
let open: string;
let closing: string;
let foreign: string;

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
}
const seen = async (ctx: LocationContext) => (await onlyAssigned(db, ctx, await checklistDay(db, ctx, today))).map((l) => l.list.name);
const firstTask = async (id: string) => (await checklistDay(db, owner, today)).find((l) => l.list.id === id)!.tasks[0].task.id;
const staffRow = async (id: string) => (await db.select().from(staffMembers).where(eq(staffMembers.id, id)))[0];

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner");
  const b = await createUser(db, "Other");
  const base = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const org = await createOrganizationWithLocation(db, a, { ...base, organizationName: "Synthetic Deli Co", locationName: "Main St" });
  const orgB = await createOrganizationWithLocation(db, b, { ...base, organizationName: "Other Tenant", locationName: "Elm" });
  owner = await resolveLocationAccess(db, a, org.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  ({ today } = await locationToday(db, owner));
  const crew = async (name: string) => {
    const r = await addTeamMember(db, owner, { name, email: `${name.split(" ")[0]}@example.test`, role: "employee", locations: [owner.locationId], permissions: null, password: "" });
    return resolveLocationAccess(db, r.userId, owner.locationId);
  };
  casey = await crew("Casey Crew");
  sam = await crew("Sam Synthetic");
  open = await saveChecklist(db, owner, null, { name: "Open: Line", shift: "open", dueTime: "00:00", active: true, tasks: "Ovens on" });
  closing = await saveChecklist(db, owner, null, { name: "Close: Line", shift: "close", dueTime: "00:00", active: true, tasks: "Mop" });
  foreign = await saveChecklist(db, other, null, { name: "Theirs", active: true, tasks: "X" });
});

afterAll(async () => close());

describe("assigning checklists to a login", () => {
  it("shows everything until something is assigned", async () => {
    expect(await assignedChecklistIds(db, casey)).toBeNull();
    expect(await seen(casey)).toEqual(["Open: Line", "Close: Line"]);
  });

  it("limits only that person, on the page, in alerts and when ticking tasks", async () => {
    await assignChecklists(db, owner, casey.userId, [closing]);
    expect(await seen(casey)).toEqual(["Close: Line"]);
    expect(await seen(sam)).toEqual(["Open: Line", "Close: Line"]);
    const alerts = (await kitchenAlerts(db, casey)).filter((a) => a.kind === "checklist").map((a) => a.text);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("Close: Line");
    expect(await code(setTaskDone(db, casey, await firstTask(open), true, "CC"))).toBe("forbidden");
    expect(await code(setTaskDone(db, casey, await firstTask(closing), true, "CC"))).toBe("ok");
    expect(await code(setTaskDone(db, sam, await firstTask(open), true, "SS"))).toBe("ok");
    expect((await assigneesByChecklist(db, owner)).get(closing)).toEqual(["Casey Crew"]);
  });

  it("never locks out someone who runs the kitchen", async () => {
    await assignChecklists(db, owner, owner.userId, [open]);
    expect(await seen(owner)).toHaveLength(2);
    expect(await code(setTaskDone(db, owner, await firstTask(closing), false, null))).toBe("ok");
    await assignChecklists(db, owner, owner.userId, []);
  });

  it("goes back to every checklist when cleared", async () => {
    await assignChecklists(db, owner, casey.userId, []);
    expect(await seen(casey)).toHaveLength(2);
  });

  it("checks permission, tenant and location", async () => {
    expect(await code(assignChecklists(db, casey, casey.userId, [open]))).toBe("forbidden");
    expect(await code(checklistLogins(db, casey))).toBe("forbidden");
    expect(await code(assignChecklists(db, owner, casey.userId, [foreign]))).toBe("bad_request");
    expect(await code(assignChecklists(db, owner, other.userId, [open]))).toBe("not_found");
    const [elm] = await db.insert(locations).values({ organizationId: owner.organizationId, name: "Elm St" }).returning();
    const atElm = await resolveLocationAccess(db, owner.userId, elm.id);
    expect(await code(assignChecklists(db, atElm, casey.userId, []))).toBe("not_found");
  });
});

describe("assigning from the employee page", () => {
  const profile = { jobTitle: "", phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "" };
  let caseyStaff: string;
  let samStaff: string;

  it("suggests a login by name or email, and saves the match", async () => {
    caseyStaff = await saveStaffProfile(db, owner, null, { ...profile, name: "casey crew" });
    samStaff = await saveStaffProfile(db, owner, null, { ...profile, name: "Sammy", email: "SAM@example.test" });
    expect(await employeeLogins(db, owner, await staffRow(caseyStaff))).toMatchObject({ selected: casey.userId, suggested: true });
    expect(await employeeLogins(db, owner, await staffRow(samStaff))).toMatchObject({ selected: sam.userId, suggested: true });
    await assignEmployeeChecklists(db, owner, caseyStaff, casey.userId, [open]);
    expect(await seen(casey)).toEqual(["Open: Line"]);
    expect(await employeeLogins(db, owner, await staffRow(caseyStaff))).toMatchObject({ selected: casey.userId, suggested: false });
  });

  it("matches a login to one employee, and clears the old login when the match changes", async () => {
    expect(await code(assignEmployeeChecklists(db, owner, samStaff, casey.userId, [open]))).toBe("conflict");
    await assignEmployeeChecklists(db, owner, caseyStaff, null, []);
    expect(await assignedChecklistIds(db, casey)).toBeNull();
    // A bad checklist leaves the match alone too.
    expect(await code(assignEmployeeChecklists(db, owner, samStaff, sam.userId, [foreign]))).toBe("bad_request");
    expect((await staffRow(samStaff)).userId).toBeNull();
    expect(await code(assignEmployeeChecklists(db, other, samStaff, null, []))).toBe("not_found");
  });

  it("forgets the match and assignments when someone leaves the team", async () => {
    await assignEmployeeChecklists(db, owner, samStaff, sam.userId, [open]);
    await removeTeamMember(db, owner, sam.userId);
    expect((await staffRow(samStaff)).userId).toBeNull();
    expect(await assignedChecklistIds(db, owner, sam.userId)).toBeNull();
  });
});

describe("weekly checklists", () => {
  it("keeps check-offs until the week ends, while daily lists start fresh", async () => {
    const weekly = await saveChecklist(db, owner, null, { name: "Weekly: Line", shift: "weekly", active: true, tasks: "Coolers" });
    const daily = await saveChecklist(db, owner, null, { name: "Any day", active: true, tasks: "Wipe" });
    const monday = startOfWeek(today, 1);
    const done = async (id: string, date: string) => (await checklistDay(db, owner, date)).find((l) => l.list.id === id)!.doneCount;
    const [w, d] = [await firstTask(weekly), await firstTask(daily)];
    for (const taskId of [w, d]) await db.insert(checklistCompletions).values({ organizationId: owner.organizationId, locationId: owner.locationId, taskId, businessDate: monday, initials: "MO" });

    expect([await done(weekly, monday), await done(weekly, addDays(monday, 6))]).toEqual([1, 1]);
    expect([await done(weekly, addDays(monday, -1)), await done(weekly, addDays(monday, 7))]).toEqual([0, 0]);
    expect([await done(daily, monday), await done(daily, addDays(monday, 1))]).toEqual([1, 0]);

    // Checking it again later in the week keeps who did it first, and unchecking clears the week.
    await setTaskDone(db, owner, w, true, "ZZ");
    const rows = () => db.select().from(checklistCompletions).where(eq(checklistCompletions.taskId, w));
    expect((await rows()).map((r) => r.initials)).toEqual(["MO"]);
    await setTaskDone(db, owner, w, false, null);
    expect(await rows()).toHaveLength(0);
  });
});
