import { describe, expect, it } from "vitest";
import { bakerOffAfter, closedReason, HOLIDAYS, prepDays, type ClosureSettings } from "../closures";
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

describe("baker off the next day", () => {
  // Wednesday 2026-12-16 prep; the past week sold 10 Wed, 20 Thu, 30 Fri, 40 Sat.
  const usage = new Map<string, NodeUsage>([["2026-12-09", 10], ["2026-12-10", 20], ["2026-12-11", 30], ["2026-12-12", 40]].map(([d, q]) => [d as string, new Map([["i:x", D(q)]])]));
  const s: CoverSettings = { countAt: "open", coverShare: 60, cushionPct: 0 };
  const bread: SheetNode = { key: "i:x", name: "Bun", group: "Bread", unit: "each", perUnit: D(1), whole: true };
  const need = (n: SheetNode, closed: string[] = [], settings = s) => {
    const is = (d: string) => closed.includes(d);
    return buildPrepSheet([n], "2026-12-16", usage, settings, prepDays("2026-12-16", is), bakerOffAfter("2026-12-16", is)).lines[0].need.toNumber();
  };

  it("covers the whole day off and the next day until the cover time, for bread only", () => {
    expect(need(bread)).toBe(48); // 10 + 20 + 30 × 60%
    expect(need({ ...bread, group: "Meat" })).toBe(22); // 10 + 20 × 60%
    expect(need(bread, [], { ...s, countAt: "after_lunch" })).toBe(42);
    expect(need(bread, [], { ...s, countAt: "close" })).toBe(38);
    expect(need({ ...bread, extra: D(50) })).toBe(98);
  });

  it("follows closed days", () => {
    expect(need(bread, ["2026-12-17"])).toBe(28); // closed on the day off: the normal sheet
    expect(need(bread, ["2026-12-18"])).toBe(54); // back Saturday: 10 + 20 + 40 × 60%
    expect(need(bread, ["2026-12-18", "2026-12-19"])).toBe(30);
  });

  it("grows item rules to the longer time", () => {
    const rule = { dayShare: null, max: null };
    expect(need({ ...bread, rule: { ...rule, min: D(32) } })).toBe(52); // 32 × 2.6 / 1.6
    expect(need({ ...bread, rule: { ...rule, max: D(16) } })).toBe(26);
    expect(need({ ...bread, rule: { ...rule, fixed: D(5) } })).toBe(10);
    expect(need({ ...bread, rule: { ...rule, dayShare: D("0.45") } })).toBe(48);
    expect(need({ ...bread, rule: { ...rule, cushionPct: D(25) } })).toBe(60);
  });
});
