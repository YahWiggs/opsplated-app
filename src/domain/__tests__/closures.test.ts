import { describe, expect, it } from "vitest";
import { closedReason, HOLIDAYS, prepDays, type ClosureSettings } from "../closures";
import { D } from "../money";
import { employerTaxes } from "../labor/laborImport";
import { buildPrepSheet, type CoverSettings, type NodeUsage, type SheetNode } from "../inventory/prepEstimate";
import { addDays } from "../sales/sales";
import { costByDay, withPayrollTax } from "../schedule";

const none: ClosureSettings = { storeHours: null, closedHolidays: [], closedDates: [] };
const holiday = (key: string, year: number) => HOLIDAYS.find((h) => h.key === key)!.date(year);

describe("closed days", () => {
  it("works out holidays that move each year", () => {
    expect([2025, 2026, 2027, 2038].map((y) => holiday("easter", y))).toEqual(["2025-04-20", "2026-04-05", "2027-03-28", "2038-04-25"]);
    expect([2026, 2027].map((y) => holiday("thanksgiving", y))).toEqual(["2026-11-26", "2027-11-25"]);
    expect([2026, 2027].map((y) => holiday("memorial_day", y))).toEqual(["2026-05-25", "2027-05-31"]);
    expect([2026, 2027].map((y) => holiday("labor_day", y))).toEqual(["2026-09-07", "2027-09-06"]);
  });

  it("is open every day until something is set, then explains why it's closed", () => {
    expect(closedReason(none, "2026-12-25")).toBeNull();
    const open = { open: null, close: null };
    const s: ClosureSettings = { storeHours: [null, open, open, open, open, open, open], closedHolidays: ["christmas_day"], closedDates: [{ date: "2026-12-28", name: "Remodel" }, { date: "2026-12-29", name: "" }] };
    expect(closedReason(s, "2026-12-25")).toBe("Christmas Day");
    expect(closedReason(s, "2027-12-25")).toBe("Christmas Day");
    expect(closedReason(s, "2026-12-27")).toBe("Closed Sundays");
    expect(closedReason(s, "2026-12-28")).toBe("Remodel");
    expect(closedReason(s, "2026-12-29")).toBe("Closed day");
    expect(closedReason(s, "2026-12-26")).toBeNull();
  });

  it("carries prep over one closed day but not a longer closure", () => {
    const closed = (...days: string[]) => (d: string) => days.includes(d);
    expect(prepDays("2026-12-24", closed())).toEqual({ open: true, next: "2026-12-25" });
    expect(prepDays("2026-12-24", closed("2026-12-25"))).toEqual({ open: true, next: "2026-12-26" });
    expect(prepDays("2026-12-24", closed("2026-12-25", "2026-12-26"))).toEqual({ open: true, next: null });
    expect(prepDays("2026-12-25", closed("2026-12-25")).open).toBe(false);
  });
});

describe("prep around closed days", () => {
  // 2026-12-24 is a Thursday. Thursdays use 10, Fridays 20, Saturdays 40.
  const usage = new Map<string, NodeUsage>();
  for (let d = "2026-11-12"; d < "2026-12-24"; d = addDays(d, 1)) usage.set(d, new Map([["i:x", D([5, 5, 5, 5, 10, 20, 40][new Date(`${d}T12:00:00Z`).getUTCDay()])]]));
  const node: SheetNode = { key: "i:x", name: "Bun", group: "Bread", unit: "each", perUnit: D(1), whole: true };
  const min: SheetNode = { ...node, rule: { dayShare: null, max: null, min: D(500), minWeekend: D(500) } };
  const fixed: SheetNode = { ...node, rule: { dayShare: null, max: null, fixed: D(7) } };
  const s: CoverSettings = { countAt: "open", coverShare: 50, cushionPct: 0 };
  const need = (n: SheetNode, settings: CoverSettings, days?: Parameters<typeof buildPrepSheet>[4]) => buildPrepSheet([n], "2026-12-24", usage, settings, days).lines[0].need.toNumber();

  it("uses the next open day", () => {
    expect(need(node, s)).toBe(20); // 10 + half of Friday's 20
    expect(need(node, s, { open: true, next: "2026-12-26" })).toBe(30); // 10 + half of Saturday's 40
    expect(need(node, s, { open: true, next: null })).toBe(10);
  });

  it("needs nothing on a closed day, whatever the minimum or fixed amount", () => {
    const closed = { open: false, next: "2026-12-26" };
    expect([node, min, fixed].map((n) => need(n, s, closed))).toEqual([0, 0, 0]);
    expect(need(min, s, { open: true, next: null })).toBe(500);
    expect(need(min, { ...s, countAt: "close" }, { open: true, next: null })).toBe(0);
  });
});

describe("payroll tax", () => {
  it("adds the percent to wages unless the file has its own taxes", () => {
    expect(employerTaxes("1000", "0", "0").toNumber()).toBe(0);
    expect(employerTaxes("1000", "0", "8.25").toNumber()).toBe(82.5);
    expect(employerTaxes("1000", "60", "8.25").toNumber()).toBe(60);
  });

  it("raises scheduled labor cost by the percent, position rates included", () => {
    const staff = [{ name: "Amy", hourlyRate: "10", weeklySalary: null, hireDate: null, jobs: [{ position: "Baker", rate: "20" }], minHoursWeek: null, maxHoursWeek: null, maxDaysWeek: null }];
    const shift = (id: string, position: string | null) => ({ id, employeeName: "Amy", position, shiftDate: "2026-12-21", startTime: "08:00", endTime: "09:00", breakMinutes: 0 });
    const cost = (pct: string) => costByDay([shift("1", null), shift("2", "Baker")], withPayrollTax(staff, pct)).get("2026-12-21")!.cost.toNumber();
    expect(cost("0")).toBe(30);
    expect(cost("10")).toBe(33);
  });
});
