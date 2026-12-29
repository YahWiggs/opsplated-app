import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { employeeRequests, memberships, scheduleShifts, staffMembers } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { assignEmployeeChecklists, employeeLogins, linkEmployeeLogin } from "@/server/services/checklistAssignments";
import { autoFillWeek, saveStaffingNeeds } from "@/server/services/autofill";
import { listRequests, locationToday, submitRequest, withdrawRequest } from "@/server/services/ops";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { copyWeek, getScheduleSettings, listRoster, moveScheduleShift, publishWeek, saveScheduleSettings, saveScheduleShift, saveStaffProfile, scheduleWeekData } from "@/server/services/schedule";
import { removeTeamMember } from "@/server/services/team";
import { answerSwap, decideRequest, problemsFor, requestsWaiting, requestSwap, scheduleName, swapTeam, upcomingShifts } from "@/server/services/shiftSwaps";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC. Amy, Bo and Cy have logins; Dee is on the roster without one.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext, amy: LocationContext, bo: LocationContext, cy: LocationContext, other: LocationContext;
let week: string;

async function expectAppError(p: Promise<unknown>, code: string) {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
}

const shift = (employeeName: string, day: number, startTime = "09:00", endTime = "15:00", position = "Cashier") =>
  saveScheduleShift(db, owner, null, { employeeName, position, shiftDate: addDays(week, day), startTime, endTime, breakMinutes: 0 });
const holder = async (id: string) => (await db.select().from(scheduleShifts).where(eq(scheduleShifts.id, id)))[0].employeeName;
const request = async (shiftId: string) => (await db.select().from(employeeRequests).where(eq(employeeRequests.shiftId, shiftId)))[0];
const approval = async (on: boolean) => {
  const s = await getScheduleSettings(db, owner);
  await saveScheduleSettings(db, owner, { positions: s.positions, presets: [], laborTargetPct: "", overtimeAfter: "40", dayStart: s.dayStart, dayEnd: s.dayEnd, swapNeedsApproval: on });
};

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const ownerId = await createUser(db, "Owner");
  const a = await createOrganizationWithLocation(db, ownerId, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const b = await createOrganizationWithLocation(db, await createUser(db, "Rival"), { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  owner = await resolveLocationAccess(db, ownerId, a.location.id);
  const crew = async (name: string, orgId: string, locationId: string) => {
    const userId = await createUser(db, name);
    await db.insert(memberships).values({ userId, organizationId: orgId, locationId, role: "employee" });
    return resolveLocationAccess(db, userId, locationId);
  };
  amy = await crew("Amy", a.organization.id, a.location.id);
  bo = await crew("bo", a.organization.id, a.location.id); // different capitals from the roster
  cy = await crew("Cy", a.organization.id, a.location.id);
  other = await crew("Bo", b.organization.id, b.location.id);
  for (const name of ["Amy", "Bo", "Cy", "Dee"]) {
    await saveStaffProfile(db, owner, null, { name, jobTitle: "Cashier", phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "", hourlyRate: "17.31" });
  }
  week = addDays((await locationToday(db, owner)).weekStart, 7);
});

beforeEach(async () => {
  await db.delete(employeeRequests);
  await db.delete(scheduleShifts);
  await approval(true);
  await publishWeek(db, owner, week, true);
});

afterAll(async () => close());

describe("with manager approval on", () => {
  it("is on until a store turns it off", async () => {
    expect((await getScheduleSettings(db, other)).swapNeedsApproval).toBe(true);
  });

  it("goes teammate, then manager, then schedule", async () => {
    const s = await shift("Amy", 1);
    expect(await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" })).toEqual({ state: "asked", cover: "Bo", thenManager: true });
    expect(await requestsWaiting(db, bo)).toEqual({ asked: 1, toApprove: 0 });
    expect(await requestsWaiting(db, owner)).toEqual({ asked: 0, toApprove: 0 });
    const r = await request(s);
    await expectAppError(answerSwap(db, cy, r.id, true), "forbidden");
    await expectAppError(answerSwap(db, amy, r.id, true), "forbidden");
    await expectAppError(answerSwap(db, other, r.id, true), "not_found");
    expect(await answerSwap(db, bo, r.id, true)).toEqual({ state: "manager", reasons: [] });
    expect(await holder(s)).toBe("Amy");
    expect((await requestsWaiting(db, owner)).toApprove).toBe(1);
    await expectAppError(decideRequest(db, bo, r.id, "approved", null), "forbidden");
    await decideRequest(db, owner, r.id, "approved", null);
    expect(await holder(s)).toBe("Bo");
    const data = await scheduleWeekData(db, owner, week);
    expect(data.changedSincePublish).toBe(true);
    expect(data.shifts[0].staffMemberId).toBe(data.roster.find((x) => x.name === "Bo")!.id);
  });

  it("ends when the teammate says no, even after a yes", async () => {
    const s = await shift("Amy", 1);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    const r = await request(s);
    await answerSwap(db, bo, r.id, true);
    expect(await answerSwap(db, bo, r.id, false)).toEqual({ state: "declined" });
    expect(await request(s)).toMatchObject({ status: "denied", response: "Bo can't do it." });
    await expectAppError(answerSwap(db, bo, r.id, true), "invalid_state");
    // Amy can ask someone else now.
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Cy" });
  });

  it("trades two shifts, and shows it on both days", async () => {
    const a = await shift("Amy", 1);
    const b = await shift("Bo", 9); // the week after
    await publishWeek(db, owner, addDays(week, 7), true);
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: a, coverName: "Cy", tradeShiftId: b }), "bad_request");
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: a, coverName: "Bo", tradeShiftId: b });
    expect((await scheduleWeekData(db, owner, addDays(week, 7))).swaps).toHaveLength(1);
    const r = await request(a);
    await answerSwap(db, bo, r.id, true);
    await decideRequest(db, owner, r.id, "approved", null);
    expect([await holder(a), await holder(b)]).toEqual(["Bo", "Amy"]);
  });

  it("won't approve once the shift has gone to someone else, and lets only one pick-up win", async () => {
    const s = await shift("Amy", 1);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    await saveScheduleShift(db, owner, s, { employeeName: "Cy", position: "Cashier", shiftDate: addDays(week, 1), startTime: "09:00", endTime: "15:00", breakMinutes: 0 });
    await expectAppError(decideRequest(db, owner, (await request(s)).id, "approved", null), "invalid_state");
    expect(await holder(s)).toBe("Cy");

    const open = await shift("", 2);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: open, coverName: "Amy" });
    await requestSwap(db, bo, { employeeName: "Bo", shiftId: open, coverName: "Bo" });
    await expectAppError(requestSwap(db, bo, { employeeName: "Bo", shiftId: open, coverName: "Bo" }), "duplicate");
    const rows = (await listRequests(db, owner)).filter((x) => x.shiftId === open);
    const results = await Promise.allSettled(rows.map((x) => decideRequest(db, owner, x.id, "approved", null)));
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const after = (await listRequests(db, owner)).filter((x) => x.shiftId === open);
    expect(after.map((x) => x.status).sort()).toEqual(["approved", "denied"]);
    expect(await holder(open)).toBe(after.find((x) => x.status === "approved")!.employeeName);
  });

  it("asks the teammate again if the shift's times changed", async () => {
    const s = await shift("Amy", 1);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    await saveScheduleShift(db, owner, s, { employeeName: "Amy", position: "Cashier", shiftDate: addDays(week, 1), startTime: "05:00", endTime: "15:00", breakMinutes: 0 });
    await expectAppError(answerSwap(db, bo, (await request(s)).id, true), "invalid_state");
  });
});

describe("with manager approval off", () => {
  beforeEach(() => approval(false));

  it("updates the schedule as soon as the teammate says yes", async () => {
    const s = await shift("Amy", 1);
    expect(await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" })).toEqual({ state: "asked", cover: "Bo", thenManager: false });
    expect(await holder(s)).toBe("Amy");
    expect(await answerSwap(db, bo, (await request(s)).id, true)).toEqual({ state: "done" });
    expect(await holder(s)).toBe("Bo");
  });

  it("gives an open shift to whoever picks it up", async () => {
    const s = await shift("", 1);
    expect(await requestSwap(db, bo, { employeeName: "Bo", shiftId: s, coverName: "Bo" })).toEqual({ state: "done" });
    expect(await holder(s)).toBe("Bo");
    await expectAppError(requestSwap(db, cy, { employeeName: "Cy", shiftId: s, coverName: "Cy" }), "invalid_state");
  });

  it("still needs a manager when nobody covers, the cover has no login, or someone else sent it", async () => {
    const s = await shift("Amy", 1);
    expect((await requestSwap(db, amy, { employeeName: "Amy", shiftId: s })).state).toBe("manager");
    await withdrawRequest(db, amy, (await request(s)).id);
    await db.delete(employeeRequests);
    expect((await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Dee" })).state).toBe("manager");
    await db.delete(employeeRequests);
    // Bo can't take Amy's shift by sending it himself.
    expect((await requestSwap(db, bo, { employeeName: "Amy", shiftId: s, coverName: "Bo" })).state).toBe("manager");
    expect(await holder(s)).toBe("Amy");
  });

  it("still needs a manager when it causes overtime or a clash", async () => {
    const s = await shift("Amy", 1);
    await shift("Bo", 1, "14:00", "20:00");
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    const r = await request(s);
    expect(await answerSwap(db, bo, r.id, true)).toEqual({ state: "manager", reasons: ["Bo: Overlaps another shift"] });
    expect(await holder(s)).toBe("Amy");
    expect(await problemsFor(db, owner, r)).toEqual(["Bo: Overlaps another shift"]);

    await submitRequest(db, cy, { employeeName: "Cy", kind: "time_off", startDate: addDays(week, 3) });
    const off = await shift("", 3);
    expect(await requestSwap(db, cy, { employeeName: "Cy", shiftId: off, coverName: "Cy" })).toEqual({ state: "manager", reasons: ["Cy: Asked for this day off"] });
  });
});

describe("what people can touch", () => {
  it("keeps unposted, past and other stores' shifts out of reach", async () => {
    const s = await shift("Amy", 1);
    const past = await saveScheduleShift(db, owner, null, { employeeName: "Amy", position: "", shiftDate: addDays(week, -14), startTime: "09:00", endTime: "15:00", breakMinutes: 0 });
    await publishWeek(db, owner, addDays(week, -14), true);
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: past, coverName: "Bo" }), "invalid_state");
    await expectAppError(requestSwap(db, other, { employeeName: "Bo", shiftId: s, coverName: "Bo" }), "not_found");
    expect(await upcomingShifts(db, amy)).toHaveLength(1);
    await publishWeek(db, owner, week, false);
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" }), "not_found");
    expect(await upcomingShifts(db, amy)).toHaveLength(0);
    expect(await upcomingShifts(db, owner)).toHaveLength(1);
  });

  it("checks names, one request per shift, and never returns pay", async () => {
    const s = await shift("Amy", 1);
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Nobody Known" }), "bad_request");
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Amy" }), "invalid_state");
    await expectAppError(requestSwap(db, bo, { employeeName: "Bo", shiftId: s, coverName: "Cy" }), "bad_request");
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    await expectAppError(requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Cy" }), "duplicate");
    expect(await swapTeam(db, amy)).toEqual(["Amy", "Bo", "Cy", "Dee"]);
    const seen = [await listRequests(db, amy), await upcomingShifts(db, amy), await problemsFor(db, amy, await request(s))];
    expect(JSON.stringify(seen)).not.toContain("17.31");
  });

  it("applies a manager's swap right away and settles what was waiting", async () => {
    const s = await shift("Amy", 1);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    expect(await requestSwap(db, owner, { employeeName: "Amy", shiftId: s, coverName: "Dee" })).toEqual({ state: "done" });
    expect(await holder(s)).toBe("Dee");
    const left = await db.select().from(employeeRequests).where(and(eq(employeeRequests.shiftId, s), eq(employeeRequests.status, "pending")));
    expect(left).toHaveLength(0);
  });
});

describe("employees linked to a login", () => {
  const staff = async (name: string) => (await listRoster(db, owner, { includeInactive: true })).find((r) => r.name === name)!;
  const requireLogin = async (on: boolean) => {
    const s = await getScheduleSettings(db, owner);
    await saveScheduleSettings(db, owner, { positions: s.positions, presets: [], laborTargetPct: "", overtimeAfter: "40", dayStart: s.dayStart, dayEnd: s.dayEnd, requireLogin: on });
  };

  beforeEach(async () => {
    await db.update(staffMembers).set({ userId: null });
    await requireLogin(false);
  });
  afterAll(() => requireLogin(false));

  it("swaps by the linked login, whatever its name is", async () => {
    await linkEmployeeLogin(db, owner, (await staff("Dee")).id, cy.userId);
    expect(await scheduleName(db, cy)).toBe("Dee");
    const s = await shift("Amy", 1);
    expect(await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Dee" })).toMatchObject({ state: "asked", cover: "Dee" });
    expect((await requestsWaiting(db, cy)).asked).toBe(1);
    await approval(false);
    expect(await answerSwap(db, cy, (await request(s)).id, true)).toEqual({ state: "done" });
    expect(await holder(s)).toBe("Dee");
  });

  it("doesn't take a login for a teammate of the same name who is linked to another one", async () => {
    await linkEmployeeLogin(db, owner, (await staff("Bo")).id, cy.userId);
    expect(await scheduleName(db, bo)).toBe("");
    expect(await scheduleName(db, other)).toBe("Bo"); // another store's link doesn't reach here
    const s = await shift("Amy", 1);
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: s, coverName: "Bo" });
    await expectAppError(answerSwap(db, bo, (await request(s)).id, true), "forbidden");
    expect(await answerSwap(db, cy, (await request(s)).id, true)).toMatchObject({ state: "manager" });
  });

  it("suggests a login by first name only when just one person has it", async () => {
    const profile = { jobTitle: "Cashier", phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "" };
    await db.update(staffMembers).set({ active: false }).where(eq(staffMembers.name, "Cy"));
    const one = await saveStaffProfile(db, owner, null, { ...profile, name: "Cy Longname" });
    const row = async (id: string) => (await listRoster(db, owner)).find((r) => r.id === id)!;
    expect(await employeeLogins(db, owner, await row(one))).toMatchObject({ selected: cy.userId, suggested: true });
    const two = await saveStaffProfile(db, owner, null, { ...profile, name: "Cy Another" });
    expect(await employeeLogins(db, owner, await row(one))).toMatchObject({ selected: null });
    await db.delete(staffMembers).where(eq(staffMembers.id, one));
    await db.delete(staffMembers).where(eq(staffMembers.id, two));
    await db.update(staffMembers).set({ active: true }).where(eq(staffMembers.name, "Cy"));
  });

  it("is off until a store turns it on, and then only blocks new shifts", async () => {
    expect((await getScheduleSettings(db, other)).requireLogin).toBe(false);
    const dee = await shift("Dee", 1);
    const a = await shift("Amy", 1);
    await linkEmployeeLogin(db, owner, (await staff("Amy")).id, amy.userId);
    await requireLogin(true);
    expect((await getScheduleSettings(db, other)).requireLogin).toBe(false);
    await expectAppError(shift("Dee", 3), "invalid_state");
    await expectAppError(shift("Not On Roster", 3), "invalid_state");
    await expectAppError(shift("Bo", 3), "invalid_state"); // same name as a login, but not linked
    await expectAppError(moveScheduleShift(db, owner, a, { employeeName: "Dee", shiftDate: addDays(week, 3) }), "invalid_state");
    await expectAppError(moveScheduleShift(db, owner, dee, { employeeName: "Dee", shiftDate: addDays(week, 3) }, true), "invalid_state");
    await shift("", 3);
    await shift("amy", 3);
    // Dee keeps the shift, and it can still be changed.
    await moveScheduleShift(db, owner, dee, { employeeName: "Dee", shiftDate: addDays(week, 2) });
    await saveScheduleShift(db, owner, dee, { employeeName: "Dee", position: "Cashier", shiftDate: addDays(week, 2), startTime: "10:00", endTime: "15:00", breakMinutes: 0 });
    expect(await holder(dee)).toBe("Dee");
    // Saving the setup from a form without the field leaves it on.
    await approval(true);
    expect((await getScheduleSettings(db, owner)).requireLogin).toBe(true);
  });

  it("covers swaps, copied weeks and auto-fill too", async () => {
    await linkEmployeeLogin(db, owner, (await staff("Amy")).id, amy.userId);
    const a = await shift("Amy", 1);
    await shift("Dee", 2);
    // Sent before the rule was turned on.
    await requestSwap(db, amy, { employeeName: "Amy", shiftId: a, coverName: "Dee" });
    await requireLogin(true);
    await expectAppError(decideRequest(db, owner, (await request(a)).id, "approved", null), "invalid_state");
    await expectAppError(requestSwap(db, owner, { employeeName: "Amy", shiftId: a, coverName: "Dee" }), "invalid_state");
    expect(await holder(a)).toBe("Amy");
    const next = addDays(week, 7);
    expect(await copyWeek(db, owner, next)).toEqual({ shifts: 2, noLogin: ["Dee"] });
    expect((await scheduleWeekData(db, owner, next)).shifts.map((s) => [s.employeeName, !!s.staffMemberId])).toEqual([["Amy", true], [null, false]]);
    const after = addDays(week, 14);
    await saveStaffingNeeds(db, owner, [{ position: "Cashier", start: "09:00", end: "13:00", breakMinutes: "0", counts: ["0", "2", "0", "0", "0", "0", "0"] }]);
    const report = await autoFillWeek(db, owner, after, { from: "needs" });
    expect(report.filled).toBe(1);
    expect(report.open[0].reasons.join()).toContain("Not linked to a login: Bo, Cy, Dee");
  });

  it("stops scheduling someone whose login was removed or whose link was cleared", async () => {
    const id = (await staff("Cy")).id;
    await linkEmployeeLogin(db, owner, id, cy.userId);
    await requireLogin(true);
    await shift("Cy", 1);
    await assignEmployeeChecklists(db, owner, id, null, []);
    await expectAppError(shift("Cy", 2), "invalid_state");
    await linkEmployeeLogin(db, owner, id, cy.userId);
    await removeTeamMember(db, owner, cy.userId);
    await expectAppError(shift("Cy", 2), "invalid_state");
  });
});
