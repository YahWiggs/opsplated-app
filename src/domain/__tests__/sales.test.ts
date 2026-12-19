import { describe, expect, it } from "vitest";
import { findOverlaps, granularityOf, missingDates, normalizeSummaryRow, reconcileWeekAgainstDays } from "../sales/sales";

// SYNTHETIC sales figures for tests only.

describe("summary normalization", () => {
  it("excludes tax, tips and gift cards from sales", () => {
    const n = normalizeSummaryRow({
      startDate: "2026-12-07", endDate: "2026-12-07",
      netFood: "3200.00", netBeverage: "450.00", netOther: "100.00",
      tax: "300.00", tips: "410.00", giftCardSold: "100.00",
      refundsIncludedInNet: true, giftCardsIncludedInNet: true,
    });
    expect(n.netSales?.toFixed(2)).toBe("3650.00");
    expect(n.netOtherSales?.toFixed(2)).toBe("0.00");
    expect(n.tax.toFixed(2)).toBe("300.00");
  });

  it("does not double-subtract refunds already in net", () => {
    const n = normalizeSummaryRow({ startDate: "2026-12-07", endDate: "2026-12-07", netFood: "1000", refunds: "40", refundsIncludedInNet: true });
    expect(n.netFoodSales?.toString()).toBe("1000");
  });

  it("subtracts refunds when the POS reports them separately", () => {
    const n = normalizeSummaryRow({ startDate: "2026-12-07", endDate: "2026-12-07", netFood: "1000", refunds: "40", refundsIncludedInNet: false });
    expect(n.netFoodSales?.toString()).toBe("960");
  });

  it("keeps weekly summaries weekly", () => {
    const n = normalizeSummaryRow({ startDate: "2026-12-07", endDate: "2026-12-13", netFood: "24850", refundsIncludedInNet: true });
    expect(n.granularity).toBe("weekly");
  });

  it("rejects periods that are neither a day nor a week", () => {
    expect(granularityOf("2026-12-01", "2026-12-03")).toBe("period");
    expect(granularityOf("2026-08-17", "2026-08-31")).toBe("period");
    expect(() => granularityOf("2026-08-01", "2026-09-15")).toThrow();
  });

  it("warns when there is no food split", () => {
    const n = normalizeSummaryRow({ startDate: "2026-12-07", endDate: "2026-12-07", netTotal: "500", refundsIncludedInNet: true });
    expect(n.netFoodSales).toBeNull();
    expect(n.netSales?.toString()).toBe("500");
    expect(n.warnings.join(" ")).toMatch(/food/);
  });

  it("handles zero sales days", () => {
    const n = normalizeSummaryRow({ startDate: "2026-12-25", endDate: "2026-12-25", netFood: "0", refundsIncludedInNet: true });
    expect(n.netSales?.toString()).toBe("0");
  });
});

describe("overlaps", () => {
  const existingWeek = { id: "w1", startDate: "2026-12-07", endDate: "2026-12-13", granularity: "weekly" as const };
  const existingDay = { id: "d1", startDate: "2026-12-14", endDate: "2026-12-14", granularity: "daily" as const };

  it("blocks a daily report inside an existing weekly report", () => {
    const c = findOverlaps([{ startDate: "2026-12-09", endDate: "2026-12-09", granularity: "daily" }], [existingWeek]);
    expect(c[0].kind).toBe("daily_inside_weekly");
  });
  it("blocks a weekly report covering existing days", () => {
    const c = findOverlaps([{ startDate: "2026-12-14", endDate: "2026-12-20", granularity: "weekly" }], [existingDay]);
    expect(c[0].kind).toBe("weekly_covers_daily");
  });
  it("blocks a re-upload of the same period", () => {
    const c = findOverlaps([{ ...existingWeek }], [existingWeek]);
    expect(c[0].kind).toBe("same_period");
  });
  it("blocks duplicate dates inside one upload", () => {
    const d = { startDate: "2026-12-15", endDate: "2026-12-15", granularity: "daily" as const };
    expect(findOverlaps([d, d], [])).toHaveLength(1);
  });
  it("allows adjacent periods", () => {
    expect(findOverlaps([{ startDate: "2026-12-15", endDate: "2026-12-21", granularity: "weekly" }], [existingWeek, existingDay])).toHaveLength(0);
  });
});

describe("weekly vs daily reconciliation", () => {
  it("compares without adding", () => {
    const r = reconcileWeekAgainstDays("7000.00", ["1000", "1000", "1000", "1000", "1000", "1000", "999.99"]);
    expect(r.matches).toBe(true);
    expect(r.difference.toFixed(2)).toBe("0.01");
  });
});

describe("coverage", () => {
  it("lists dates with no approved report", () => {
    expect(missingDates("2026-12-01", "2026-12-05", [{ startDate: "2026-12-02", endDate: "2026-12-03" }])).toEqual([
      "2026-12-01", "2026-12-04", "2026-12-05",
    ]);
  });
  it("crosses DST and month boundaries by calendar date", () => {
    expect(missingDates("2026-03-07", "2026-03-09", [])).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
  });
});

describe("check count", () => {
  const base = { startDate: "2026-12-01", endDate: "2026-12-01", netFood: "100", refundsIncludedInNet: true };
  it("is optional and must be a whole number", () => {
    expect(normalizeSummaryRow(base).checkCount).toBeNull();
    expect(normalizeSummaryRow({ ...base, checkCount: "1,204" }).checkCount).toBe(1204);
    expect(() => normalizeSummaryRow({ ...base, checkCount: "12.5" })).toThrow(/whole number/);
    expect(() => normalizeSummaryRow({ ...base, checkCount: "-3" })).toThrow(/whole number/);
  });
});
