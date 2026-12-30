import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { locations, memberships, scheduleShifts } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { autoFillWeek, getStaffingNeeds, pastWeeks, saveStaffingNeeds, staffingNeedsFromWeek, undoAutoFill, type StaffingNeedInput } from "@/server/services/autofill";
import { saveAvailability, setSalesEstimate } from "@/server/services/kitchen";
import { locationToday, submitRequest } from "@/server/services/ops";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { getScheduleSettings, moveScheduleShift, publishWeek, saveScheduleSettings, saveScheduleShift, saveStaffProfile, shiftsBetween } from "@/server/services/schedule";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let crew: LocationContext;
let other: LocationContext;
let thisWeek: string;
/** Two weeks out, so every day is still ahead. */
let week: string;
const day = (n: number) => addDays(week, n);

async function expectAppError(p: Promise<unknown>, code: string) {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
}

const profile = (name: string, jobTitle: string, extra: Record<string, unknown> = {}) => ({ name, jobTitle, phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "", hourlyRate: "10", ...extra });
// Weeks start on Monday here. Counts are Sunday first.
const need = (position: string, counts: string[], start = "06:00", end = "14:00"): StaffingNeedInput => ({ position, start, end, breakMinutes: "0", counts });
const weekShifts = (start = week) => shiftsBetween(db, owner, start, addDays(start, 6));

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const c = await createUser(db, "Casey Crew");
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values({ userId: c, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  crew = await resolveLocationAccess(db, c, orgA.location.id);
  ({ weekStart: thisWeek } = await locationToday(db, owner));
  week = addDays(thisWeek, 14);
  await saveStaffProfile(db, owner, null, profile("Amy", "Cashier"));
  await saveStaffProfile(db, owner, null, profile("Bo", "Cashier"));
  await saveStaffProfile(db, owner, null, profile("Cy", "Baker"));
  await saveStaffProfile(db, owner, null, profile("Dee", ""));
});

afterAll(async () => close());

beforeEach(async () => {
  await db.delete(scheduleShifts);
  await publishWeek(db, owner, week, false);
});

describe("staffing needs", () => {
  it("saves and checks them, without touching the rest of the setup", async () => {
    const s = await getScheduleSettings(db, owner);
    await saveScheduleSettings(db, owner, { positions: s.positions, presets: [], laborTargetPct: "25", overtimeAfter: "40", dayStart: "06:00", dayEnd: "23:00" });
    await saveStaffingNeeds(db, owner, [need("Cashier", ["", "2", "1", "0", "", "", ""])]);
    expect(await getStaffingNeeds(db, owner)).toEqual([{ position: "Cashier", start: "06:00", end: "14:00", breakMinutes: 0, counts: [0, 2, 1, 0, 0, 0, 0] }]);
    expect((await getScheduleSettings(db, owner)).laborTargetPct).toBe("25.00");
    await saveScheduleSettings(db, owner, { positions: s.positions, presets: [], laborTargetPct: "25", overtimeAfter: "40", dayStart: "06:00", dayEnd: "23:00" });
    expect(await getStaffingNeeds(db, owner)).toHaveLength(1);
    await expectAppError(saveStaffingNeeds(db, owner, [need("Cashier", ["1.5"])]), "bad_request");
    await expectAppError(saveStaffingNeeds(db, owner, [need("Cashier", ["-1"])]), "bad_request");
    await expectAppError(saveStaffingNeeds(db, owner, [need("", ["1"])]), "bad_request");
    await expectAppError(saveStaffingNeeds(db, owner, [need("Cashier", ["1"], "06:00", "06:00")]), "bad_request");
    await expectAppError(saveStaffingNeeds(db, crew, []), "forbidden");
    expect(await getStaffingNeeds(db, other)).toEqual([]);
  });
});

describe("auto-fill from needs", () => {
  it("drafts around time off, availability and shifts already there, and leaves the rest open with reasons", async () => {
    await saveStaffingNeeds(db, owner, [need("Cashier", ["0", "2", "2", "1", "0", "0", "0"]), need("Baker", ["0", "1", "0", "0", "0", "0", "0"], "05:00", "13:00")]);
    await submitRequest(db, owner, { employeeName: "Amy", kind: "time_off", startDate: day(1), endDate: day(1), fromTime: "", toTime: "", details: "" });
    await saveAvailability(db, owner, "Cy", [0, 1, 2, 3, 4, 5, 6].map((d) => ({ weekday: d, mode: d === 1 ? "off" : "any", fromTime: "", toTime: "" })) as Parameters<typeof saveAvailability>[3]);
    const mine = await saveScheduleShift(db, owner, null, { employeeName: "Bo", position: "Cashier", shiftDate: day(0), startTime: "07:00", endTime: "14:00", breakMinutes: 0 });

    const r = await autoFillWeek(db, owner, week, { from: "needs" });
    const got = (await weekShifts()).map((s) => [s.shiftDate, s.position, s.employeeName, s.autoFilled]);
    expect(got).toEqual(expect.arrayContaining([
      [day(0), "Cashier", "Bo", false],
      [day(0), "Cashier", "Amy", true],
      [day(1), "Cashier", "Bo", true],
      [day(1), "Cashier", null, true],
      [day(0), "Baker", null, true],
    ]));
    expect(got).toHaveLength(6);
    expect(r.filled).toBe(3);
    expect(r.open).toHaveLength(2);
    expect(r.open.find((o) => o.date === day(1))!.reasons).toContain("Asked for the time off: Amy");
    expect(r.open.find((o) => o.date === day(0))!.reasons).toEqual(["Not available then: Cy"]);
    expect(r.noPosition).toEqual(["Dee"]);
    expect((await weekShifts()).find((s) => s.id === mine)!.startTime).toBe("07:00");

    // Running it again adds nothing twice, and tries the open ones again.
    await saveStaffProfile(db, owner, null, profile("Eve", "Baker"));
    const again = await autoFillWeek(db, owner, week, { from: "needs" });
    expect([again.filled, again.open.length]).toEqual([1, 1]);
    expect(await weekShifts()).toHaveLength(6);

    // Undo keeps what was entered or changed by hand.
    const changed = (await weekShifts()).find((s) => s.employeeName === "Eve")!;
    await moveScheduleShift(db, owner, changed.id, { employeeName: "Eve", shiftDate: day(2) });
    expect(await undoAutoFill(db, owner, week)).toBe(4);
    expect((await weekShifts()).map((s) => s.employeeName)).toEqual(["Bo", "Eve"]);
    await expectAppError(undoAutoFill(db, owner, week), "bad_request");
  });

  it("two at once don't double the week", async () => {
    await saveStaffingNeeds(db, owner, [need("Cashier", ["1", "1", "1", "1", "1", "1", "1"])]);
    await Promise.all([autoFillWeek(db, owner, week, { from: "needs" }), autoFillWeek(db, owner, week, { from: "needs" })]);
    expect(await weekShifts()).toHaveLength(7);
  });

  it("won't write to a posted week or a past one, and posting accepts the draft", async () => {
    await autoFillWeek(db, owner, week, { from: "needs" });
    await publishWeek(db, owner, week, true);
    await expectAppError(autoFillWeek(db, owner, week, { from: "needs" }), "conflict");
    await expectAppError(undoAutoFill(db, owner, week), "conflict");
    expect((await weekShifts()).some((s) => s.autoFilled)).toBe(false);
    await expectAppError(autoFillWeek(db, owner, addDays(thisWeek, -7), { from: "needs" }), "bad_request");
    await expectAppError(autoFillWeek(db, owner, day(1), { from: "needs" }), "bad_request");
  });

  it("leaves days that have already gone alone", async () => {
    const { today } = await locationToday(db, owner);
    await autoFillWeek(db, owner, thisWeek, { from: "needs" });
    const dates = (await weekShifts(thisWeek)).map((s) => s.shiftDate);
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every((d) => d >= today)).toBe(true);
  });

  it("skips closed days", async () => {
    await db.update(locations).set({ closedDates: [{ date: day(3), name: "Remodel" }] }).where(eq(locations.id, owner.locationId));
    const r = await autoFillWeek(db, owner, week, { from: "needs" });
    expect(r.closed).toEqual([{ date: day(3), reason: "Remodel" }]);
    expect((await weekShifts()).some((s) => s.shiftDate === day(3))).toBe(false);
    await db.update(locations).set({ closedDates: [] }).where(eq(locations.id, owner.locationId));
  });

  it("checks the cost against the labor target", async () => {
    const blind = await autoFillWeek(db, owner, week, { from: "needs" });
    expect(blind.cost).toMatchObject({ total: 560, pct: null, over: null });
    expect(blind.cost!.daysWithoutSales).toHaveLength(7);
    for (let i = 0; i < 7; i++) await setSalesEstimate(db, owner, day(i), "200");
    // 56 hours at $10 is $560, on $1,400 of sales with a 25% target ($350).
    expect((await autoFillWeek(db, owner, week, { from: "needs" })).cost).toMatchObject({ total: 560, sales: 1400, pct: 40, target: 25, over: 210 });
  });

  it("is for people who write the schedule, in their own store", async () => {
    await expectAppError(autoFillWeek(db, crew, week, { from: "needs" }), "forbidden");
    await expectAppError(undoAutoFill(db, crew, week), "forbidden");
    await expectAppError(autoFillWeek(db, other, week, { from: "needs" }), "bad_request");
    expect(await weekShifts()).toHaveLength(0);
  });
});

describe("auto-fill from a past week", () => {
  it("keeps everyone where they were and only changes the conflicts", async () => {
    const past = addDays(week, -21);
    const add = (employeeName: string, d: number, notes = "") => saveScheduleShift(db, owner, null, { employeeName, position: "Cashier", shiftDate: addDays(past, d), startTime: "06:00", endTime: "14:00", breakMinutes: 0, notes });
    await add("Amy", 0, "Count the safe");
    await add("Amy", 1, "Train Bo");
    await add("Bo", 2);
    const r = await autoFillWeek(db, owner, week, { from: "week", week: past });
    // Amy asked for day 1 off in an earlier test.
    expect((await weekShifts()).map((s) => [s.shiftDate, s.employeeName, s.notes])).toEqual([[day(0), "Amy", "Count the safe"], [day(1), "Bo", null], [day(2), "Bo", null]]);
    expect(r.changed).toEqual([{ date: day(1), label: "Cashier 6a–2p", name: "Bo", reasons: ["Asked for the time off: Amy"] }]);
    expect(r.emptyDays).toEqual([day(3), day(4), day(5), day(6)]);

    expect(await pastWeeks(db, owner, week)).toEqual([{ weekStart: past, shifts: 3 }]);
    expect(await staffingNeedsFromWeek(db, owner, past)).toEqual([{ position: "Cashier", start: "06:00", end: "14:00", breakMinutes: 0, counts: [0, 1, 1, 1, 0, 0, 0] }]);
    await expectAppError(staffingNeedsFromWeek(db, other, past), "bad_request");
    await expectAppError(autoFillWeek(db, owner, week, { from: "week", week }), "bad_request");
  });
});
