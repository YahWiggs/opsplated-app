import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { auditEvents, memberships, scheduleShifts, scheduleWeeks, staffMembers, timeEntries } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { laborSummary } from "@/server/services/labor";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { publishWeek, saveScheduleShift, saveStaffProfile } from "@/server/services/schedule";
import { clockIn, clockOut, deleteTimeEntry, hoursWeek, missedClockOuts, myClock, myStaff, saveTimeEntry, setTimeClock } from "@/server/services/timeClock";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let casey: LocationContext;
let nobody: LocationContext;
let other: LocationContext;
let caseyId: string;
let danaId: string;

// Monday Dec 7, 2026, in New York (UTC-5). Weeks start on Monday.
const WEEK = "2026-12-07";
const at = (s: string) => new Date(`2026-12-${s}:00-05:00`);

async function expectAppError(p: Promise<unknown>, code: string) {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
}

const profile = (name: string) => ({ name, jobTitle: "Line", phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "", hourlyRate: "17.77" });
const typed = (staffId: string, date: string, inTime: string, outTime: string, extra = {}) => ({ staffId, date, inTime, outTime, breakMinutes: "", note: "", ...extra });

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const [a, b, c, n] = [await createUser(db, "Owner A"), await createUser(db, "Owner B"), await createUser(db, "casey crew"), await createUser(db, "No Match")];
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values([c, n].map((userId) => ({ userId, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" as const })));
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  casey = await resolveLocationAccess(db, c, orgA.location.id);
  nobody = await resolveLocationAccess(db, n, orgA.location.id);
  caseyId = await saveStaffProfile(db, owner, null, profile("Casey Crew"));
  danaId = await saveStaffProfile(db, owner, null, profile("Dana Deli"));
});

beforeEach(async () => {
  await db.delete(timeEntries);
  await db.delete(scheduleShifts);
  await db.delete(scheduleWeeks);
  await setTimeClock(db, owner, false);
  await setTimeClock(db, owner, true, at("01T00:00"));
});

afterAll(async () => close());

const shift = (employeeName: string, shiftDate: string, startTime: string, endTime: string) => saveScheduleShift(db, owner, null, { employeeName, position: "Line", shiftDate, startTime, endTime, breakMinutes: 0, notes: "" });
const person = async (ctx: LocationContext, name: string, now: Date) => (await hoursWeek(db, ctx, WEEK, now)).people.find((p) => p.name === name)!;

describe("clocking in and out", () => {
  it("is off until a manager turns it on", async () => {
    await expectAppError(setTimeClock(db, casey, false), "forbidden");
    await setTimeClock(db, owner, false);
    expect(await myClock(db, casey)).toBeNull();
    await expectAppError(clockIn(db, casey, null), "invalid_state");
  });

  it("records the hours, once, on whole minutes", async () => {
    await clockIn(db, casey, null, new Date(at("08T08:00").getTime() + 42_000));
    await expectAppError(clockIn(db, casey, null, at("08T09:00")), "invalid_state");
    await clockOut(db, casey, null, at("08T14:30"));
    await expectAppError(clockOut(db, casey, null, at("08T15:00")), "invalid_state");
    const [e] = await db.select().from(timeEntries);
    expect(e).toMatchObject({ staffMemberId: caseyId, workDate: "2026-12-08", clockIn: at("08T08:00"), clockOut: at("08T14:30") });
  });

  it("makes one clock-in from two taps at once", async () => {
    const r = await Promise.allSettled([1, 2, 3].map(() => clockIn(db, casey, null, at("08T08:00"))));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(timeEntries)).toHaveLength(1);
  });

  it("only lets managers clock someone else, and never another store's people", async () => {
    await expectAppError(clockIn(db, casey, danaId), "forbidden");
    await expectAppError(clockIn(db, nobody, null), "invalid_state");
    await setTimeClock(db, other, true);
    await expectAppError(clockIn(db, other, danaId), "not_found");
    expect(await clockIn(db, owner, danaId, at("08T08:00"))).toBe("Dana Deli");
    await expectAppError(clockOut(db, casey, danaId, at("08T09:00")), "forbidden");
  });

  it("uses the login a manager matched before the name", async () => {
    await db.update(staffMembers).set({ userId: casey.userId }).where(eq(staffMembers.id, danaId));
    expect(await myStaff(db, casey)).toEqual({ id: danaId, name: "Dana Deli" });
    await db.update(staffMembers).set({ userId: owner.userId }).where(eq(staffMembers.id, danaId));
    await db.update(staffMembers).set({ userId: nobody.userId }).where(eq(staffMembers.id, caseyId));
    // Same name, but the employee is matched to someone else's login.
    expect(await myStaff(db, casey)).toBeNull();
    await db.update(staffMembers).set({ userId: null });
  });
});

describe("missed clock-outs", () => {
  it("doesn't block the next day, counts as 0 hours, and is fixed by a manager", async () => {
    await clockIn(db, casey, null, at("08T08:00"));
    await clockIn(db, casey, null, at("09T08:00"));
    const now = at("09T12:00");
    expect((await myClock(db, casey, now))!.missed!.workDate).toBe("2026-12-08");
    const [m] = await missedClockOuts(db, owner, now);
    expect(m).toMatchObject({ name: "Casey Crew", workDate: "2026-12-08" });
    let p = await person(owner, "Casey Crew", now);
    expect([p.toFix, p.worked.toNumber(), p.difference]).toEqual([1, 4, null]);

    await expectAppError(saveTimeEntry(db, casey, m.id, typed(caseyId, "2026-12-08", "08:00", "16:00"), now), "forbidden");
    await expectAppError(saveTimeEntry(db, owner, m.id, typed(caseyId, "2026-12-08", "08:00", ""), now), "bad_request");
    await saveTimeEntry(db, owner, m.id, typed(caseyId, "2026-12-08", "08:00", "16:00", { breakMinutes: "30", note: "Forgot" }), now);
    p = await person(owner, "Casey Crew", now);
    expect([p.toFix, p.worked.toNumber()]).toEqual([0, 11.5]);
    const [log] = await db.select().from(auditEvents).where(eq(auditEvents.action, "time_entry.changed"));
    expect(log.data).toMatchObject({ employee: "Casey Crew", before: { out: null }, after: { breakMinutes: 30 } });
  });
});

describe("a manager's changes", () => {
  const now = at("09T12:00");
  it("adds hours, across midnight too, and refuses overlaps, the future and bad breaks", async () => {
    await saveTimeEntry(db, owner, null, typed(danaId, "2026-12-08", "18:00", "01:00"), now);
    const [e] = await db.select().from(timeEntries);
    expect(e).toMatchObject({ workDate: "2026-12-08", clockOut: at("09T01:00") });
    await expectAppError(saveTimeEntry(db, owner, null, typed(danaId, "2026-12-09", "00:30", "03:00"), now), "overlap");
    await expectAppError(saveTimeEntry(db, owner, null, typed(danaId, "2026-12-09", "09:00", "13:00"), now), "bad_request");
    await expectAppError(saveTimeEntry(db, owner, null, typed(danaId, "2026-12-09", "09:00", "09:30", { breakMinutes: "30" }), now), "bad_request");
    await expectAppError(saveTimeEntry(db, owner, e.id, typed(caseyId, "2026-12-08", "18:00", "01:00"), now), "bad_request");
    await saveTimeEntry(db, owner, null, typed(danaId, "2026-12-09", "01:00", "02:00"), now);
    await expectAppError(deleteTimeEntry(db, casey, e.id), "forbidden");
    await expectAppError(deleteTimeEntry(db, other, e.id), "not_found");
    await deleteTimeEntry(db, owner, e.id);
    expect(await db.select().from(timeEntries)).toHaveLength(1);
  });

  it("won't leave someone clocked in twice", async () => {
    await clockIn(db, casey, null, at("09T08:00"));
    await expectAppError(saveTimeEntry(db, owner, null, typed(caseyId, "2026-12-09", "07:00", ""), now), "overlap");
  });
});

describe("worked vs scheduled", () => {
  it("compares finished days and shows who didn't come in", async () => {
    await shift("Casey Crew", "2026-12-08", "08:00", "14:00");
    await shift("Casey Crew", "2026-12-10", "08:00", "14:00");
    await shift("Dana Deli", "2026-12-08", "08:00", "12:00");
    await shift("Not On List", "2026-12-08", "08:00", "12:00");
    await clockIn(db, casey, null, at("08T08:20"));
    await clockOut(db, casey, null, at("08T14:20"));
    const now = at("09T12:00");
    const p = await person(owner, "Casey Crew", now);
    expect([p.scheduled, p.worked, p.difference].map(Number)).toEqual([12, 6, 0]);
    expect(p.days[1].flags.map((f) => f.text)).toEqual(["In 20 min late", "Out 20 min late"]);
    const d = await person(owner, "Dana Deli", now);
    expect([Number(d.difference), d.days[1].flags[0].text]).toEqual([-4, "No clock-in"]);
    expect((await person(owner, "Not On List", now)).staffId).toBeNull();
  });

  it("shows employees only their own hours, posted shifts only, and no pay", async () => {
    await shift("Casey Crew", "2026-12-08", "08:00", "14:00");
    await clockIn(db, owner, danaId, at("08T08:00"));
    const now = at("08T10:00");
    let mine = await hoursWeek(db, casey, WEEK, now);
    expect(mine.people.map((p) => p.name)).toEqual(["Casey Crew"]);
    expect(Number(mine.people[0].scheduled)).toBe(0);
    expect((await myClock(db, casey, now))!.shifts).toEqual([]);
    await publishWeek(db, owner, WEEK, true);
    mine = await hoursWeek(db, casey, WEEK, now);
    expect(Number(mine.people[0].scheduled)).toBe(6);
    expect((await myClock(db, casey, now))!.shifts).toHaveLength(1);
    expect((await hoursWeek(db, nobody, WEEK, now)).people).toEqual([]);
    expect(JSON.stringify([mine, await hoursWeek(db, owner, WEEK, now)])).not.toContain("17.77");
    await expectAppError(missedClockOuts(db, casey), "forbidden");
  });

  it("never adds clocked hours to labor cost", async () => {
    await clockIn(db, casey, null, at("08T08:00"));
    await clockOut(db, casey, null, at("08T16:00"));
    expect((await laborSummary(db, owner)).rows).toEqual([]);
    const n = await db.execute<{ n: number }>(sql`select count(*)::int n from labor_entries`);
    expect(n.rows[0].n).toBe(0);
  });
});
