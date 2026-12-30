import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { listRequests, locationToday, submitRequest } from "@/server/services/ops";
import {
  clearWeek,
  dayNotesBetween,
  deleteDayNote,
  getScheduleSettings,
  listRoster,
  moveScheduleShift,
  publishWeek,
  saveDayNote,
  saveScheduleSettings,
  saveScheduleShift,
  saveStaffProfile,
  scheduleWeekData,
  setRosterActive,
  shiftsBetween,
} from "@/server/services/schedule";
import { decideRequest, requestSwap } from "@/server/services/shiftSwaps";
import { salesForecast, setSalesEstimate } from "@/server/services/kitchen";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let lead: LocationContext;
let crew: LocationContext;
let other: LocationContext;
let week: string;

async function expectAppError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected AppError ${code}`);
}

const profile = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  jobTitle: "Cashier",
  phone: "",
  email: "",
  hireDate: "",
  minHoursWeek: "",
  maxHoursWeek: "",
  maxDaysWeek: "",
  notes: "",
  ...extra,
});

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const c = await createUser(db, "Casey Crew");
  const l = await createUser(db, "Lee Lead");
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values([
    { userId: c, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" },
    { userId: l, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "shift_lead" },
  ]);
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  crew = await resolveLocationAccess(db, c, orgA.location.id);
  lead = await resolveLocationAccess(db, l, orgA.location.id);
  ({ weekStart: week } = await locationToday(db, owner));
});

afterAll(async () => close());

describe("roster", () => {
  it("saves pay, positions and limits, and hides pay from people who can't see labor", async () => {
    const id = await saveStaffProfile(db, owner, null, { ...profile("Amy Synthetic", { maxHoursWeek: "30", maxDaysWeek: "5" }), hourlyRate: "12", jobs: [{ position: "Baker", rate: "14.50" }] });
    await expectAppError(saveStaffProfile(db, owner, null, profile("amy synthetic")), "duplicate");
    await expectAppError(saveStaffProfile(db, crew, null, profile("Nope")), "forbidden");
    await expectAppError(saveStaffProfile(db, owner, null, profile("Bad Limits", { minHoursWeek: "30", maxHoursWeek: "20" })), "bad_request");
    const [amy] = await listRoster(db, owner);
    expect(amy).toMatchObject({ name: "Amy Synthetic", hourlyRate: "12.0000", maxDaysWeek: 5, jobs: [{ position: "Baker", rate: "14.5" }] });
    const crewView = (await listRoster(db, crew))[0];
    expect(crewView.hourlyRate).toBeNull();
    expect(crewView.jobs[0].rate).toBeNull();
    // Rename carries over to shifts.
    await saveScheduleShift(db, owner, null, { employeeName: "Amy Synthetic", shiftDate: week, startTime: "06:00", endTime: "14:00", breakMinutes: 30 });
    await saveStaffProfile(db, owner, id, { ...profile("Amy S", { maxHoursWeek: "30", maxDaysWeek: "5" }), hourlyRate: "12", jobs: [{ position: "Baker", rate: "14.50" }] });
    const shifts = await shiftsBetween(db, owner, week, addDays(week, 6));
    expect(shifts.map((s) => [s.employeeName, s.staffMemberId])).toEqual([["Amy S", id]]);
    expect(await listRoster(db, other)).toHaveLength(0);
  });
});

describe("salary", () => {
  it("saves a salary, keeps the hourly rate for later, and hides both from people who can't see labor", async () => {
    const id = await saveStaffProfile(db, owner, null, { ...profile("Pat Salaried"), payType: "hourly", hourlyRate: "25" });
    const pat = async (ctx: LocationContext) => (await listRoster(db, ctx)).find((r) => r.id === id)!;
    await expectAppError(saveStaffProfile(db, owner, id, { ...profile("Pat Salaried"), payType: "salary", salaryAmount: "" }), "bad_request");
    await expectAppError(saveStaffProfile(db, owner, id, { ...profile("Pat Salaried"), payType: "salary", salaryAmount: "0" }), "bad_request");
    await saveStaffProfile(db, owner, id, { ...profile("Pat Salaried"), payType: "salary", salaryAmount: "$52,000", salaryPeriod: "year" });
    expect(await pat(owner)).toMatchObject({ hourlyRate: "25.0000", salaryAmount: "52000.0000", salaryPeriod: "year", weeklySalary: "1000" });
    expect(await pat(crew)).toMatchObject({ hourlyRate: null, salaryAmount: null, weeklySalary: null });
    await saveStaffProfile(db, owner, id, { ...profile("Pat Salaried"), payType: "hourly", hourlyRate: "26" });
    expect(await pat(owner)).toMatchObject({ hourlyRate: "26.0000", salaryAmount: null, weeklySalary: null });
    await setRosterActive(db, owner, id, false);
  });
});

describe("week board", () => {
  it("hides a draft week from the crew until it's posted, and flags changes after", async () => {
    await saveScheduleShift(db, owner, null, { employeeName: "", position: "Line", shiftDate: addDays(week, 1), startTime: "10:00", endTime: "14:00", breakMinutes: 0, notes: "Catering help" });
    let crewWeek = await scheduleWeekData(db, crew, week);
    expect(crewWeek.visible).toBe(false);
    expect(crewWeek.shifts).toHaveLength(0);
    await expectAppError(publishWeek(db, crew, week, true), "forbidden");
    await publishWeek(db, owner, week, true);
    crewWeek = await scheduleWeekData(db, crew, week);
    expect(crewWeek.visible).toBe(true);
    expect(crewWeek.shifts.map((s) => s.employeeName)).toEqual(["Amy S", null]);
    expect(crewWeek.changedSincePublish).toBe(false);
    await new Promise((r) => setTimeout(r, 5));
    const open = crewWeek.shifts.find((s) => !s.employeeName)!;
    await moveScheduleShift(db, owner, open.id, { employeeName: "Amy S", shiftDate: addDays(week, 2) }, true);
    expect((await scheduleWeekData(db, owner, week)).changedSincePublish).toBe(true);
    expect((await shiftsBetween(db, owner, week, addDays(week, 6))).length).toBe(3);
  });

  it("keeps day notes per location", async () => {
    const id = await saveDayNote(db, owner, null, { noteDate: addDays(week, 3), kind: "catering", title: "Office lunch", details: "40 boxes", atTime: "11:30", headcount: "40" });
    await expectAppError(saveDayNote(db, owner, null, { noteDate: week, kind: "party", title: "x" }), "bad_request");
    await expectAppError(saveDayNote(db, lead, null, { noteDate: week, kind: "note", title: "x" }), "forbidden");
    expect((await dayNotesBetween(db, owner, week, addDays(week, 6))).map((n) => [n.kind, n.headcount])).toEqual([["catering", 40]]);
    expect(await dayNotesBetween(db, other, week, addDays(week, 6))).toHaveLength(0);
    await expectAppError(deleteDayNote(db, other, id), "not_found");
    await deleteDayNote(db, owner, id);
  });

  it("saves setup with defaults until changed", async () => {
    expect((await getScheduleSettings(db, owner)).positions.length).toBeGreaterThan(0);
    await saveScheduleSettings(db, owner, {
      positions: [{ name: "Cashier", color: "#2f6fd6" }, { name: "Line", color: "#d9822b" }],
      presets: [{ label: "Open", start: "06:00", end: "14:00", breakMinutes: "30", position: "" }],
      laborTargetPct: "24",
      overtimeAfter: "40",
      dayStart: "06:00",
      dayEnd: "22:00",
    });
    const s = await getScheduleSettings(db, owner);
    expect(s.positions.map((p) => p.name)).toEqual(["Cashier", "Line"]);
    expect(s.laborTargetPct).toBe("24.00");
    await expectAppError(saveScheduleSettings(db, owner, { positions: [{ name: "A", color: "#000000" }, { name: "a", color: "#000000" }], presets: [], laborTargetPct: "", overtimeAfter: "40", dayStart: "06:00", dayEnd: "22:00" }), "bad_request");
  });
});

describe("requests", () => {
  it("handles part-day time off, blackout days and shift swaps", async () => {
    await saveDayNote(db, owner, null, { noteDate: addDays(week, 4), kind: "blackout", title: "Inventory" });
    await expectAppError(submitRequest(db, crew, { employeeName: "Casey Crew", kind: "time_off", startDate: addDays(week, 3), endDate: addDays(week, 5) }), "bad_request");
    await expectAppError(submitRequest(db, crew, { employeeName: "Casey Crew", kind: "time_off", startDate: addDays(week, 1), fromTime: "08:00" }), "bad_request");
    await submitRequest(db, crew, { employeeName: "Casey Crew", kind: "time_off", startDate: addDays(week, 1), fromTime: "08:00", toTime: "12:00" });

    const nextWeek = addDays(week, 7);
    const amyShift = { id: await saveScheduleShift(db, owner, null, { employeeName: "Amy S", shiftDate: nextWeek, startTime: "06:00", endTime: "14:00", breakMinutes: 30 }) };
    await publishWeek(db, owner, nextWeek, true);
    await requestSwap(db, crew, { employeeName: "Amy S", shiftId: amyShift.id, coverName: "Casey Crew" });
    await expectAppError(requestSwap(db, crew, { employeeName: "Amy S", shiftId: "00000000-0000-0000-0000-000000000000" }), "not_found");
    const reqs = await listRequests(db, owner);
    const swap = reqs.find((r) => r.kind === "shift_swap")!;
    expect(swap.startDate).toBe(nextWeek);
    const off = reqs.find((r) => r.kind === "time_off")!;
    expect([off.fromTime, off.toTime]).toEqual(["08:00", "12:00"]);
    await decideRequest(db, owner, swap.id, "approved", null);
    const [after] = await shiftsBetween(db, owner, nextWeek, nextWeek);
    expect(after.employeeName).toBe("Casey Crew");
  });

  it("clears a week", async () => {
    expect(await clearWeek(db, owner, week)).toBe(3);
    await expectAppError(clearWeek(db, crew, week), "forbidden");
  });
});

describe("sales estimates", () => {
  it("lets a manager set a day's sales (closed for a holiday) and go back to the forecast", async () => {
    const day = addDays(week, 3);
    await setSalesEstimate(db, owner, day, "$0");
    let f = await salesForecast(db, owner, week, 7);
    expect(f[3]).toMatchObject({ managerSet: true });
    expect(f[3].forecast?.toFixed(2)).toBe("0.00");
    await setSalesEstimate(db, owner, day, "3,250.50");
    f = await salesForecast(db, owner, week, 7);
    expect(f[3].forecast?.toFixed(2)).toBe("3250.50");
    expect((await scheduleWeekData(db, owner, week)).forecast[3].managerSet).toBe(true);
    // Other tenants and the crew can't touch it.
    expect((await salesForecast(db, other, week, 7)).some((x) => x.managerSet)).toBe(false);
    await expectAppError(setSalesEstimate(db, crew, day, "100"), "forbidden");
    await expectAppError(setSalesEstimate(db, owner, day, "lots"), "bad_request");
    await setSalesEstimate(db, owner, day, "");
    f = await salesForecast(db, owner, week, 7);
    expect(f[3].managerSet).toBe(false);
  });
});
