import { describe, expect, it } from "vitest";
import { autoFill, needsFromWeek, slotsFromNeeds, slotsFromWeek, uncoveredSlots, type AutoFillContext, type AutoFillStaff, type Slot } from "../autofill";
import { dayOfWeek } from "../calendar";
import { availabilityConflict, shiftHours } from "../ops";
import { overlaps, sameName, timeOffHits, type ShiftLike } from "../schedule";
import { addDays } from "../sales/sales";

// 2026-09-07 is a Monday.
const MON = "2026-09-07";
const DATES = Array.from({ length: 7 }, (_, i) => addDays(MON, i));

const person = (name: string, jobTitle: string | null = "Cashier", extra: Partial<AutoFillStaff> = {}): AutoFillStaff => ({
  name, jobTitle, hourlyRate: "12", weeklySalary: null, hireDate: null, jobs: [], minHoursWeek: null, maxHoursWeek: null, maxDaysWeek: null, ...extra,
});
const slot = (date: string, position = "Cashier", startTime = "06:00", endTime = "14:00", extra: Partial<Slot> = {}): Slot => ({ date, position, startTime, endTime, breakMinutes: 0, preferred: null, notes: null, ...extra });
let n = 0;
const shift = (employeeName: string | null, shiftDate: string, startTime = "06:00", endTime = "14:00", position: string | null = "Cashier"): ShiftLike => ({ id: `s${n++}`, employeeName, shiftDate, startTime, endTime, position, breakMinutes: 0 });
const ctx = (staff: AutoFillStaff[], extra: Partial<AutoFillContext> = {}): AutoFillContext => ({ staff, existing: [], nearby: [], availability: [], timeOff: [], weekdayOf: dayOfWeek, overtimeAfter: 40, ...extra });
const off = (employeeName: string, startDate: string, status = "approved", times: { fromTime?: string; toTime?: string } = {}) => ({ employeeName, startDate, endDate: startDate, fromTime: null, toTime: null, status, ...times });
const names = (r: { name: string | null }[]) => r.map((x) => x.name);

describe("staffing needs", () => {
  it("asks for each day's own count", () => {
    const slots = slotsFromNeeds([{ position: "Cashier", start: "06:00", end: "14:00", breakMinutes: 30, counts: [0, 2, 1, 0, 0, 0, 3] }], DATES, dayOfWeek);
    expect(slots.map((s) => s.date)).toEqual([DATES[0], DATES[0], DATES[1], DATES[5], DATES[5], DATES[5]]);
  });

  it("reads needs back out of a week, using the person's main position when a shift has none", () => {
    const needs = needsFromWeek([shift("Amy", MON), shift("Bo", MON), shift(null, DATES[1]), shift("Cy", MON, "05:00", "13:00", null), shift("Nobody", MON, "05:00", "13:00", null)], [person("Cy", "Baker")], dayOfWeek);
    expect(needs).toEqual([
      { position: "Baker", start: "05:00", end: "13:00", breakMinutes: 0, counts: [0, 1, 0, 0, 0, 0, 0] },
      { position: "Cashier", start: "06:00", end: "14:00", breakMinutes: 0, counts: [0, 2, 1, 0, 0, 0, 0] },
    ]);
  });

  it("counts shifts already entered, once each, when they cover at least half", () => {
    const slots = [slot(MON), slot(MON), slot(MON, "Baker")];
    expect(uncoveredSlots(slots, [shift("Amy", MON, "07:00", "14:00")], []).map((s) => s.position)).toEqual(["Cashier", "Baker"]);
    expect(uncoveredSlots(slots, [shift("Amy", MON, "12:00", "20:00")], [])).toHaveLength(3);
    expect(uncoveredSlots(slots, [shift("Cy", MON, "06:00", "14:00", null)], [person("Cy", "Baker")]).map((s) => s.position)).toEqual(["Cashier", "Cashier"]);
  });
});

describe("who can be picked", () => {
  const only = (staff: AutoFillStaff, extra: Partial<AutoFillContext> = {}, s = slot(MON)) => autoFill([s], ctx([staff], extra))[0];

  it("needs the position, as a main job or another one they do", () => {
    expect(only(person("Amy", "Dish"))).toMatchObject({ name: null, reasons: ["Nobody on the roster is set up as Cashier"] });
    expect(only(person("Amy", "Dish", { jobs: [{ position: "cashier", rate: null }] })).name).toBe("Amy");
    expect(only(person("Amy", null)).name).toBeNull();
  });

  it("respects time off, approved or only asked for, including part of a day", () => {
    expect(only(person("Amy"), { timeOff: [off("amy", MON)] })).toMatchObject({ name: null, reasons: ["Time off: Amy"] });
    expect(only(person("Amy"), { timeOff: [off("Amy", MON, "pending")] })).toMatchObject({ name: null, reasons: ["Asked for the time off: Amy"] });
    expect(only(person("Amy"), { timeOff: [off("Amy", MON, "denied")] }).name).toBe("Amy");
    expect(only(person("Amy"), { timeOff: [off("Amy", MON, "approved", { fromTime: "15:00", toTime: "18:00" })] }).name).toBe("Amy");
    expect(only(person("Amy"), { timeOff: [off("Amy", MON, "approved", { fromTime: "13:00", toTime: "18:00" })] }).name).toBeNull();
  });

  it("respects availability and hire date", () => {
    const a = { employeeName: "Amy", weekday: 1, unavailable: false, fromTime: "09:00", toTime: null };
    expect(only(person("Amy"), { availability: [a] })).toMatchObject({ name: null, reasons: ["Not available then: Amy"] });
    expect(only(person("Amy"), { availability: [a] }, slot(MON, "Cashier", "10:00", "16:00")).name).toBe("Amy");
    expect(only(person("Amy", "Cashier", { hireDate: DATES[1] }))).toMatchObject({ name: null, reasons: ["Not started yet: Amy"] });
  });

  it("never doubles someone up, even across midnight or into the next week", () => {
    expect(only(person("Amy"), { existing: [shift("Amy", MON, "16:00", "22:00")] })).toMatchObject({ name: null, reasons: ["Already working that day: Amy"] });
    expect(only(person("Amy"), { nearby: [shift("Amy", addDays(MON, -1), "22:00", "07:00")] })).toMatchObject({ name: null, reasons: ["Working an overlapping shift: Amy"] });
  });

  it("stops at overtime, their own hours and their most days", () => {
    const week = DATES.map((d) => slot(d));
    const count = (p: AutoFillStaff, extra = {}) => autoFill(week, ctx([p], extra)).filter((r) => r.name).length;
    expect(count(person("Amy"))).toBe(5);
    expect(count(person("Amy", "Cashier", { maxHoursWeek: "24" }))).toBe(3);
    expect(count(person("Amy", "Cashier", { maxHoursWeek: "60" }))).toBe(5);
    expect(count(person("Amy", "Cashier", { maxDaysWeek: 2 }))).toBe(2);
    expect(count(person("Amy", "Cashier", { weeklySalary: "1000", maxHoursWeek: "50" }))).toBe(6);
    expect(count(person("Amy"), { existing: [shift("Amy", MON, "15:00", "23:00")] })).toBe(4);
  });
});

describe("how shifts are shared", () => {
  it("spreads hours evenly and meets minimums first", () => {
    const week = DATES.slice(0, 6).map((d) => slot(d));
    const count = (staff: AutoFillStaff[]) => staff.map((p) => autoFill(week, ctx(staff)).filter((r) => r.name === p.name).length);
    expect(count([person("Amy"), person("Bo"), person("Cy")])).toEqual([2, 2, 2]);
    expect(count([person("Amy"), person("Bo", "Cashier", { minHoursWeek: "32" })])[1]).toBeGreaterThanOrEqual(4);
  });

  it("saves the only baker for the bakery", () => {
    const amy = person("Amy", "Cashier", { jobs: [{ position: "Baker", rate: null }] });
    const r = autoFill([slot(MON), slot(MON, "Baker")], ctx([amy, person("Bo")]));
    expect(names(r)).toEqual(["Bo", "Amy"]);
  });

  it("moves a teammate's shift when that's the only way to fill everything", () => {
    // Bo can only work Monday; Amy has room for one shift. Amy must take Tuesday.
    const amy = person("Amy", "Cashier", { maxHoursWeek: "8" });
    const bo = person("Bo", "Cashier", { maxHoursWeek: "8" });
    const availability = [2, 3, 4, 5, 6, 0].map((weekday) => ({ employeeName: "Bo", weekday, unavailable: true, fromTime: null, toTime: null }));
    expect(names(autoFill([slot(MON), slot(DATES[1])], ctx([amy, bo], { availability })))).toEqual(["Bo", "Amy"]);
  });

  it("avoids a close followed by an open", () => {
    const r = autoFill([slot(DATES[1])], ctx([person("Amy"), person("Bo")], { existing: [shift("Amy", MON, "14:00", "23:00"), shift("Bo", MON, "05:00", "14:30")] }));
    expect(r[0].name).toBe("Bo");
  });
});

describe("starting from a past week", () => {
  const past = [
    { ...shift("Amy", addDays(MON, -14)), notes: "Train Bo" },
    { ...shift("Bo", addDays(MON, -13)), notes: null },
    { ...shift(null, addDays(MON, -12)), notes: null },
    { ...shift("Gone", addDays(MON, -11)), notes: null },
  ];
  it("keeps people on their own shifts and only refills the conflicts", () => {
    const slots = slotsFromWeek(past, 14, DATES);
    const r = autoFill(slots, ctx([person("Amy"), person("Bo", "Dish"), person("Cy")], { timeOff: [off("Amy", MON)] }));
    expect(r[0]).toMatchObject({ name: "Cy", reasons: ["Time off: Amy"], slot: { notes: null } });
    // Bo isn't set up as a cashier, but worked it before.
    expect(r[1]).toMatchObject({ name: "Bo", reasons: [] });
    expect(["Amy", "Cy"]).toContain(r[2].name);
    expect(r[3].reasons).toEqual(["Not on the roster now: Gone"]);
  });
  it("keeps the note when the same person keeps the shift", () => {
    expect(autoFill(slotsFromWeek(past.slice(0, 1), 14, DATES), ctx([person("Amy")]))[0].slot.notes).toBe("Train Bo");
  });
});

describe("a full store", () => {
  it("fills a busy week without breaking a rule, quickly and the same way twice", () => {
    // A small repeatable pseudo-random generator.
    let seed = 7;
    const rnd = (k: number) => (seed = (seed * 48271) % 2147483647) % k;
    const jobs = ["Cashier", "Line", "Prep", "Baker"];
    const staff = Array.from({ length: 30 }, (_, i) => person(`P${i}`, jobs[i % 4], { jobs: rnd(2) ? [{ position: jobs[rnd(4)], rate: null }] : [], maxHoursWeek: [null, "20", "32"][rnd(3)], maxDaysWeek: rnd(3) ? null : 4 }));
    const availability = staff.flatMap((p) => Array.from({ length: 7 }, (_, weekday) => ({ employeeName: p.name, weekday, unavailable: rnd(6) === 0, fromTime: rnd(5) === 0 ? "09:00" : null, toTime: null })));
    const timeOff = staff.filter(() => rnd(4) === 0).map((p) => off(p.name, DATES[rnd(7)], rnd(2) ? "approved" : "pending"));
    const slots = DATES.flatMap((d) => jobs.flatMap((j) => [slot(d, j), slot(d, j, "10:00", "16:00"), slot(d, j, "15:00", "23:00")]));
    const c = ctx(staff, { availability, timeOff });
    const t = performance.now();
    const r = autoFill(slots, c);
    expect(performance.now() - t).toBeLessThan(5000);
    expect(autoFill(slots, c)).toEqual(r);
    expect(r.filter((x) => x.name).length).toBeGreaterThan(75);
    for (const p of staff) {
      const mine = r.filter((x) => x.name === p.name).map((x) => x.slot);
      expect(new Set(mine.map((s) => s.date)).size).toBe(mine.length);
      expect(mine.length).toBeLessThanOrEqual(p.maxDaysWeek ?? 7);
      expect(mine.reduce((h, s) => h + Number(shiftHours(s.startTime, s.endTime)), 0)).toBeLessThanOrEqual(Math.min(Number(p.maxHoursWeek ?? 40), 40));
      for (const s of mine) {
        expect(sameName(p.jobTitle, s.position) || p.jobs.some((j) => sameName(j.position, s.position))).toBe(true);
        expect(timeOff.some((x) => x.employeeName === p.name && timeOffHits(x, s.date, s))).toBe(false);
        expect(availabilityConflict(availability.find((a) => a.employeeName === p.name && a.weekday === dayOfWeek(s.date)), s.startTime, s.endTime)).toBeNull();
        expect(mine.some((o) => o !== s && o.date === s.date && overlaps(o, s))).toBe(false);
      }
    }
  });
});
