import { describe, expect, it } from "vitest";
import { costByDay, coverage, laborPct, overlaps, personWarnings, rateFor, shiftWarnings, timeOffHits, weekByPerson, weeklySalary, withPayrollTax, type ShiftLike, type StaffLike } from "../schedule";

const amy: StaffLike = { name: "Amy", hourlyRate: "12", weeklySalary: null, hireDate: null, jobs: [{ position: "Baker", rate: "15" }], minHoursWeek: null, maxHoursWeek: "30", maxDaysWeek: 5 };
const shift = (id: string, date: string, start: string, end: string, extra: Partial<ShiftLike> = {}): ShiftLike => ({
  id,
  employeeName: "Amy",
  position: null,
  shiftDate: date,
  startTime: start,
  endTime: end,
  breakMinutes: 0,
  ...extra,
});

describe("rateFor", () => {
  it("uses the position's rate, then the base rate", () => {
    expect(rateFor(amy, "baker")!.toString()).toBe("15");
    expect(rateFor(amy, "Cashier")!.toString()).toBe("12");
    expect(rateFor(amy, null)!.toString()).toBe("12");
    expect(rateFor(undefined, null)).toBeNull();
  });
});

describe("weekByPerson", () => {
  it("adds overtime at 1.5x after 40 hours, in shift order", () => {
    const shifts = Array.from({ length: 5 }, (_, i) => shift(String(i), `2026-12-2${i + 1}`, "08:00", "17:00"));
    const w = weekByPerson(shifts, [amy]).get("amy")!;
    expect(w.hours.toString()).toBe("45");
    expect(w.overtimeHours.toString()).toBe("5");
    expect(w.cost!.toString()).toBe(String(40 * 12 + 5 * 18));
    expect(w.days).toBe(5);
  });
  it("marks cost unknown when a rate is missing", () => {
    const w = weekByPerson([{ ...shift("1", "2026-12-21", "08:00", "12:00"), employeeName: "Zed" }], [amy]).get("zed")!;
    expect(w.cost).toBeNull();
    expect(w.missingRate).toBe(true);
  });
  it("pays overtime hours at the regular rate when the overtime rate is 1", () => {
    const shifts = ["21", "22", "23", "24", "25"].map((d, i) => shift(String(i), `2026-12-${d}`, "08:00", "17:00"));
    const w = weekByPerson(shifts, [amy], 40, 1).get("amy")!;
    expect(w.overtimeHours.toString()).toBe("5");
    const flat = [...costByDay(shifts, [amy], 40, 1).values()].reduce((t, d) => t + Number(d.cost), 0);
    expect(Number(w.cost)).toBe(flat);
    expect(Number(weekByPerson(shifts, [amy]).get("amy")!.cost)).toBeGreaterThan(flat);
  });

  it("puts overtime cost on the day it happens", () => {
    const shifts = Array.from({ length: 5 }, (_, i) => shift(String(i), `2026-12-2${i + 1}`, "08:00", "17:00"));
    const byDay = costByDay(shifts, [amy]);
    expect(byDay.get("2026-12-21")!.cost.toString()).toBe("108");
    expect(byDay.get("2026-12-25")!.cost.toString()).toBe(String(4 * 12 + 5 * 18));
  });
});

describe("salaried staff", () => {
  const pat: StaffLike = { ...amy, name: "Pat", hourlyRate: "30", weeklySalary: "1000" };
  const patShift = (date: string, end: string) => shift(`p${date}`, date, "08:00", end, { employeeName: "Pat", position: "Baker" });
  const total = (m: ReturnType<typeof costByDay>) => [...m.values()].reduce((t, d) => t + Number(d.cost), 0);

  it("turns a yearly or weekly salary into a weekly one", () => {
    expect(weeklySalary("52000", "year")!.toString()).toBe("1000");
    expect(weeklySalary("900", "week")!.toString()).toBe("900");
    expect(weeklySalary(null, "year")).toBeNull();
  });
  it("costs the same for short, normal and overtime weeks", () => {
    for (const days of [1, 5, 6]) {
      const shifts = Array.from({ length: days }, (_, i) => patShift(`2026-12-2${i + 1}`, "18:00"));
      const w = weekByPerson(shifts, [pat]).get("pat")!;
      expect(w.hours.toString()).toBe(String(days * 10));
      expect(w.cost!.toString()).toBe("1000");
      expect(total(costByDay(shifts, [pat]))).toBeCloseTo(1000, 8);
    }
  });
  it("shares the salary across days by hours", () => {
    const byDay = costByDay([patShift("2026-12-21", "18:00"), patShift("2026-12-22", "14:00"), patShift("2026-12-23", "12:00")], [pat]);
    expect([...byDay.values()].map((d) => d.cost.toString())).toEqual(["500", "300", "200"]);
  });
  it("still counts a salary with no shifts that week, once the week has a schedule", () => {
    const shifts = [shift("1", "2026-12-21", "08:00", "18:00"), shift("2", "2026-12-22", "08:00", "18:00")];
    expect(weekByPerson(shifts, [amy, pat]).get("pat")!.cost!.toString()).toBe("1000");
    expect([...costByDay(shifts, [amy, pat]).values()].map((d) => d.cost.toString())).toEqual(["620", "620"]);
    expect(costByDay([], [pat]).size).toBe(0);
    expect(weekByPerson([], [pat]).size).toBe(0);
    expect(total(costByDay(shifts, [amy, { ...pat, hireDate: "2027-01-04" }]))).toBe(240);
  });
  it("adds payroll tax to the salary", () => {
    const shifts = [patShift("2026-12-21", "18:00")];
    expect(total(costByDay(shifts, withPayrollTax([pat], 10)))).toBeCloseTo(1100, 8);
  });
});

describe("overlaps and time off", () => {
  it("handles shifts past midnight", () => {
    expect(overlaps({ startTime: "18:00", endTime: "01:00" }, { startTime: "23:30", endTime: "23:45" })).toBe(true);
    expect(overlaps({ startTime: "06:00", endTime: "10:00" }, { startTime: "10:00", endTime: "14:00" })).toBe(false);
  });
  it("matches part-day time off only when it overlaps", () => {
    const t = { employeeName: "Amy", startDate: "2026-12-22", endDate: "2026-12-22", fromTime: "08:00", toTime: "12:00", status: "approved" };
    expect(timeOffHits(t, "2026-12-22", { startTime: "13:00", endTime: "20:00" })).toBe(false);
    expect(timeOffHits(t, "2026-12-22", { startTime: "11:00", endTime: "20:00" })).toBe(true);
    expect(timeOffHits(t, "2026-12-23")).toBe(false);
  });
});

describe("shiftWarnings", () => {
  it("flags overlap, time off, availability and max hours", () => {
    const a = shift("a", "2026-12-22", "06:00", "14:00");
    const b = shift("b", "2026-12-22", "13:00", "21:00");
    const more = [shift("c", "2026-12-23", "06:00", "14:00"), shift("d", "2026-12-24", "06:00", "14:00")];
    const w = shiftWarnings(a, {
      weekShifts: [a, b, ...more],
      staff: [amy],
      availability: [{ employeeName: "Amy", weekday: 2, unavailable: false, fromTime: "07:00", toTime: "15:00" }],
      timeOff: [{ employeeName: "amy", startDate: "2026-12-22", endDate: null, fromTime: null, toTime: null, status: "pending" }],
      weekday: 2,
    }).map((x) => x.text);
    expect(w).toContain("Overlaps another shift");
    expect(w).toContain("Asked for this day off");
    expect(w.some((t) => t.startsWith("Available"))).toBe(true);
    expect(w).not.toContain("Over their 30 h max");
    const p = personWarnings("amy", [a, b, ...more], [amy]).map((x) => x.text);
    expect(p).toEqual(["Over their 30 h max"]);
  });
  it("says nothing about open shifts", () => {
    expect(shiftWarnings({ ...shift("x", "2026-12-22", "06:00", "14:00"), employeeName: null }, { weekShifts: [], staff: [], availability: [], timeOff: [], weekday: 2 })).toEqual([]);
  });
});

describe("coverage and labor %", () => {
  it("counts people on the floor per slot", () => {
    const c = coverage([{ startTime: "10:00", endTime: "14:00" }, { startTime: "11:00", endTime: "15:00" }], "10:00", "15:00", 60);
    expect(c.map((s) => s.count)).toEqual([1, 2, 2, 2, 1]);
    expect(c[0].label).toBe("10 AM");
  });
  it("divides cost by sales", () => {
    expect(laborPct("250", "1000")!.toString()).toBe("25");
    expect(laborPct("250", "0")).toBeNull();
  });
});
