import { describe, expect, it } from "vitest";
import { allocateSales, averageCheck, overlapDays } from "../sales/allocate";

const period = { startDate: "2026-12-01", endDate: "2026-12-15", netSales: "15000.00", netFoodSales: "12000.00", checkCount: 1500 };

describe("allocateSales (reporting only)", () => {
  it("counts a period fully inside the window exactly", () => {
    const a = allocateSales([period], "2026-12-01", "2026-12-31");
    expect(a.netSales.toFixed(2)).toBe("15000.00");
    expect(a.estimatedFrom).toBe(0);
    expect(a.coveredDays.size).toBe(15);
  });

  it("spreads a longer period by day and flags it", () => {
    const a = allocateSales([period], "2026-12-07", "2026-12-13");
    expect(a.netSales.toFixed(2)).toBe("7000.00");
    expect(a.netFoodSales.toFixed(2)).toBe("5600.00");
    expect(a.checks.toFixed(0)).toBe("700");
    expect(a.estimatedFrom).toBe(1);
    expect(averageCheck(a)!.toFixed(2)).toBe("10.00");
  });

  it("leaves average check empty when no period reports checks", () => {
    const a = allocateSales([{ ...period, checkCount: null }], "2026-12-01", "2026-12-15");
    expect(averageCheck(a)).toBeNull();
  });

  it("marks food as missing instead of treating it as zero", () => {
    expect(allocateSales([{ ...period, netFoodSales: null }], "2026-12-01", "2026-12-15").foodMissing).toBe(true);
  });

  it("counts overlap days inclusively", () => {
    expect(overlapDays(period, "2026-12-15", "2026-12-21")).toBe(1);
    expect(overlapDays(period, "2026-12-16", "2026-12-21")).toBe(0);
  });
});
