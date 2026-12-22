import { describe, expect, it } from "vitest";
import { availabilityConflict, budgetSummary, calibrationPassed, clockLabel, DEFAULT_TEMP_CHECKS, forecastSales, missedChecks, nextRound, orderNeeded, parseCheckpointLine, splitItemNames, prepNeeded, shiftHours, tempInRange } from "../ops";

describe("tempInRange", () => {
  it("checks open-ended ranges", () => {
    expect(tempInRange("38", null, "41")).toBe(true);
    expect(tempInRange("41.5", null, "41")).toBe(false);
    expect(tempInRange("140", "135", null)).toBe(true);
    expect(tempInRange("130", "135", null)).toBe(false);
    expect(tempInRange("70", null, null)).toBe(true);
  });
});

describe("shiftHours", () => {
  it("handles breaks and overnight shifts", () => {
    expect(shiftHours("10:00", "18:30", 30).toString()).toBe("8");
    expect(shiftHours("17:00", "01:00").toString()).toBe("8");
    expect(shiftHours("09:00", "09:15", 60).toString()).toBe("0");
  });
});

describe("prepNeeded", () => {
  it("never goes negative and treats unknown on-hand as full par", () => {
    expect(prepNeeded("10", "4").toString()).toBe("6");
    expect(prepNeeded("10", "12").toString()).toBe("0");
    expect(prepNeeded("10", null).toString()).toBe("10");
  });
});

describe("budgetSummary", () => {
  it("totals open, upcoming, overdue and spent", () => {
    const s = budgetSummary(
      [
        { status: "planned", priority: "urgent", estimatedCost: "1200", actualCost: null, targetDate: "2026-12-01", purchasedOn: null },
        { status: "approved", priority: "soon", estimatedCost: "800", actualCost: null, targetDate: "2027-02-01", purchasedOn: null },
        { status: "planned", priority: "later", estimatedCost: null, actualCost: null, targetDate: "2027-08-01", purchasedOn: null },
        { status: "purchased", priority: "soon", estimatedCost: "300", actualCost: "275.50", targetDate: null, purchasedOn: "2026-05-02" },
        { status: "purchased", priority: "soon", estimatedCost: "90", actualCost: null, targetDate: null, purchasedOn: "2025-05-02" },
        { status: "cancelled", priority: "soon", estimatedCost: "999", actualCost: null, targetDate: null, purchasedOn: null },
      ],
      "2026-12-19",
      "2027-03-19",
    );
    expect(s.openCount).toBe(3);
    expect(s.openTotal.toString()).toBe("2000");
    expect(s.urgentTotal.toString()).toBe("1200");
    expect(s.next90Total.toString()).toBe("2000");
    expect(s.overdueCount).toBe(1);
    expect(s.unestimatedCount).toBe(1);
    expect(s.spentYtd.toString()).toBe("275.5");
  });
});

describe("nextRound", () => {
  it("picks the first check with items still missing", () => {
    const C = DEFAULT_TEMP_CHECKS;
    const ab = [{ id: "a" }, { id: "b" }];
    expect(nextRound(C, ab, [])).toBe(1);
    expect(nextRound(C, ab, [{ checkpointId: "a", round: 1 }, { checkpointId: "b", round: 1 }, { checkpointId: "a", round: 2 }])).toBe(2);
    expect(nextRound(C, [{ id: "a" }], [1, 2, 3, 4].map((round) => ({ checkpointId: "a", round })))).toBe(4);
  });
  it("skips items that aren't on a check", () => {
    const items = [{ id: "a" }, { id: "b", rounds: [1] }];
    expect(nextRound(DEFAULT_TEMP_CHECKS, items, [{ checkpointId: "a", round: 1 }, { checkpointId: "b", round: 1 }])).toBe(2);
    expect(nextRound(DEFAULT_TEMP_CHECKS, items, [1, 2].map((round) => ({ checkpointId: "a", round })).concat([{ checkpointId: "b", round: 1 }]))).toBe(3);
  });
});

describe("parseCheckpointLine", () => {
  it("splits an optional station", () => {
    expect(parseCheckpointLine(" Finish table: Avocado ")).toEqual({ station: "Finish table", name: "Avocado" });
    expect(parseCheckpointLine("Walk-in cooler")).toEqual({ station: null, name: "Walk-in cooler" });
    expect(parseCheckpointLine("   ")).toBeNull();
  });
});

describe("missedChecks", () => {
  const items = [{ id: "a" }];
  it("flags checks past their time plus grace that aren't done", () => {
    expect(missedChecks(DEFAULT_TEMP_CHECKS, items, [], 8 * 60 + 59, 60)).toEqual([]);
    expect(missedChecks(DEFAULT_TEMP_CHECKS, items, [], 9 * 60, 60).map((c) => c.label)).toEqual(["Open"]);
    expect(missedChecks(DEFAULT_TEMP_CHECKS, items, [{ checkpointId: "a", round: 1 }], 12 * 60, 60).map((c) => c.label)).toEqual(["Lunch"]);
  });
  it("counts past midnight as the same business day", () => {
    expect(missedChecks(DEFAULT_TEMP_CHECKS, items, [], 25 * 60, 60)).toHaveLength(4);
  });
});

describe("clockLabel", () => {
  it("formats times", () => {
    expect(clockLabel("08:00")).toBe("8 AM");
    expect(clockLabel("15:30")).toBe("3:30 PM");
    expect(clockLabel("00:00")).toBe("12 AM");
    expect(clockLabel("12:05")).toBe("12:05 PM");
  });
});

describe("calibrationPassed", () => {
  it("allows 2°F either way", () => {
    expect(calibrationPassed("ice", "33.5")).toBe(true);
    expect(calibrationPassed("ice", "34.1")).toBe(false);
    expect(calibrationPassed("boiling", "210")).toBe(true);
    expect(calibrationPassed("boiling", "209")).toBe(false);
  });
});

describe("orderNeeded", () => {
  it("rounds up to whole units and never goes negative", () => {
    expect(orderNeeded("6", "2.5").toString()).toBe("4");
    expect(orderNeeded("6", "8").toString()).toBe("0");
    expect(orderNeeded("6", null).toString()).toBe("6");
  });
});

describe("forecastSales", () => {
  it("averages the same weekday over recent weeks", () => {
    const history = [
      { date: "2026-12-07", netSales: "1000" },
      { date: "2026-12-14", netSales: "1200" },
      { date: "2026-12-15", netSales: "900" },
    ];
    const [mon, tue, wed] = forecastSales(history, ["2026-12-21", "2026-12-22", "2026-12-23"]);
    expect(mon.forecast?.toString()).toBe("1100");
    expect(mon.basedOn).toBe(2);
    expect(tue.forecast?.toString()).toBe("900");
    expect(wed.forecast).toBeNull();
  });
  it("uses only the most recent weeks", () => {
    const history = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"].map((date, i) => ({ date, netSales: String(i * 100) }));
    expect(forecastSales(history, ["2026-12-07"], 4)[0].forecast?.toString()).toBe("250");
  });
});

describe("availabilityConflict", () => {
  it("checks a shift against availability", () => {
    expect(availabilityConflict(undefined, "09:00", "17:00")).toBeNull();
    expect(availabilityConflict({ weekday: 1, unavailable: true, fromTime: null, toTime: null }, "09:00", "17:00")).toBe("not available this day");
    expect(availabilityConflict({ weekday: 1, unavailable: false, fromTime: "10:00", toTime: "16:00" }, "09:00", "15:00")).toBe("available 10 AM–4 PM");
    expect(availabilityConflict({ weekday: 1, unavailable: false, fromTime: "10:00", toTime: null }, "10:30", "23:00")).toBeNull();
    expect(availabilityConflict({ weekday: 1, unavailable: false, fromTime: "16:00", toTime: "01:00" }, "17:00", "00:30")).toBeNull();
  });
});

describe("splitItemNames", () => {
  it("splits on commas, trims, and drops blanks", () => {
    expect(splitItemNames("3 door Meat , 2 door Veggie,, Salad,")).toEqual(["3 door Meat", "2 door Veggie", "Salad"]);
    expect(splitItemNames("Avocado")).toEqual(["Avocado"]);
    expect(splitItemNames(" , ")).toEqual([]);
  });
  it("keeps commas inside parentheses", () => {
    expect(splitItemNames("Ranch (cups, bottles), Mayo")).toEqual(["Ranch (cups, bottles)", "Mayo"]);
    expect(splitItemNames("Ranch (cups, Mayo")).toEqual(["Ranch (cups", "Mayo"]);
  });
});
