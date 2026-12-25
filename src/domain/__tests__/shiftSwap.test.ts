import { describe, expect, it } from "vitest";
import { dayOfWeek } from "../calendar";
import type { ShiftLike } from "../schedule";
import { afterSwap, swapProblems, type SwapStaff } from "../shiftSwap";

// SYNTHETIC data. 2026-06-01 is a Monday.

const shift = (id: string, employeeName: string | null, shiftDate: string, startTime = "09:00", endTime = "17:00", position: string | null = "Cashier"): ShiftLike => ({ id, employeeName, shiftDate, startTime, endTime, position, breakMinutes: 0 });
// Salary fields are unused by swaps; spread in so this builds with or without them on the staff type.
const unpaid = { hourlyRate: null, weeklySalary: null, hireDate: null };
const person = (name: string, extra: Partial<SwapStaff> = {}): SwapStaff => ({ name, jobTitle: "Cashier", ...unpaid, jobs: [], minHoursWeek: null, maxHoursWeek: null, maxDaysWeek: null, ...extra });
const ctx = (week: ShiftLike[], staff: SwapStaff[], extra = {}) => ({ weeks: [week], staff, availability: [], timeOff: [], weekdayOf: dayOfWeek, overtimeAfter: 40, ...extra });

describe("swapProblems", () => {
  const amy = shift("a", "Amy", "2026-06-02");

  it("is empty for a clean cover, and moves only the named shift", () => {
    const week = [amy, shift("b", "Bo", "2026-06-03")];
    expect(swapProblems([{ shiftId: "a", to: "Bo" }], ctx(week, [person("Amy"), person("Bo")]))).toEqual([]);
    expect(afterSwap(week, [{ shiftId: "a", to: "Bo" }]).map((s) => s.employeeName)).toEqual(["Bo", "Bo"]);
  });

  it("flags a double booking, time off, availability and a position they don't work", () => {
    const week = [amy, shift("b", "Bo", "2026-06-02", "12:00", "20:00")];
    const got = swapProblems([{ shiftId: "a", to: "Bo" }], ctx(week, [person("Bo", { jobTitle: "Baker" })], {
      availability: [{ employeeName: "Bo", weekday: 2, unavailable: true, fromTime: null, toTime: null }],
      timeOff: [{ employeeName: "Bo", startDate: "2026-06-02", endDate: "2026-06-02", fromTime: null, toTime: null, status: "approved" }],
    }));
    expect(got).toContain("Bo: Overlaps another shift");
    expect(got).toContain("Bo: Approved time off");
    expect(got).toContain("Bo: Not set up for Cashier");
    expect(got).toHaveLength(4);
  });

  it("accepts an extra position, or a person with no positions set", () => {
    expect(swapProblems([{ shiftId: "a", to: "Bo" }], ctx([amy], [person("Bo", { jobTitle: "Baker", jobs: [{ position: "cashier", rate: null }] })]))).toEqual([]);
    expect(swapProblems([{ shiftId: "a", to: "Bo" }], ctx([amy], [person("Bo", { jobTitle: null })]))).toEqual([]);
  });

  it("flags new overtime, but not overtime that was there already or a minimum still unmet", () => {
    const five = ["01", "03", "04", "05", "06"].map((d) => shift(`b${d}`, "Bo", `2026-06-${d}`));
    expect(swapProblems([{ shiftId: "a", to: "Bo" }], ctx([amy, ...five], [person("Bo")]))).toEqual(["Bo: 8 h overtime"]);
    // Bo trades one 8 h shift for another: same overtime as before.
    const six = [...five, shift("b07", "Bo", "2026-06-07")];
    expect(swapProblems([{ shiftId: "a", to: "Bo" }, { shiftId: "b07", to: "Amy" }], ctx([amy, ...six], [person("Bo"), person("Amy")]))).toEqual([]);
    expect(swapProblems([{ shiftId: "a", to: "Bo" }], ctx([amy], [person("Bo", { minHoursWeek: "30" })]))).toEqual([]);
  });

  it("doesn't count the shift given up in a same-day trade as a clash", () => {
    const week = [amy, shift("b", "Bo", "2026-06-02", "12:00", "20:00")];
    expect(swapProblems([{ shiftId: "a", to: "Bo" }, { shiftId: "b", to: "Amy" }], ctx(week, [person("Amy"), person("Bo")]))).toEqual([]);
  });
});
