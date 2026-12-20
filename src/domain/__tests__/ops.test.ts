import { describe, expect, it } from "vitest";
import { budgetSummary, nextRound, parseCheckpointLine, prepNeeded, shiftHours, tempInRange } from "../ops";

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
    expect(nextRound(["a", "b"], [])).toBe(1);
    expect(nextRound(["a", "b"], [{ checkpointId: "a", round: 1 }, { checkpointId: "b", round: 1 }, { checkpointId: "a", round: 2 }])).toBe(2);
    expect(nextRound(["a"], [1, 2, 3, 4].map((round) => ({ checkpointId: "a", round })))).toBe(4);
  });
});

describe("parseCheckpointLine", () => {
  it("splits an optional station", () => {
    expect(parseCheckpointLine(" Finish table: Avocado ")).toEqual({ station: "Finish table", name: "Avocado" });
    expect(parseCheckpointLine("Walk-in cooler")).toEqual({ station: null, name: "Walk-in cooler" });
    expect(parseCheckpointLine("   ")).toBeNull();
  });
});
