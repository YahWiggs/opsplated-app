import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bucketForItemGroup, isQuSummaryReport, parseQuSummaryReport, parseQuSummaryReports } from "../sales/quSummary";

// SYNTHETIC fixture shaped like a QU POS Summary Report export.
const bytes = new Uint8Array(readFileSync("tests/fixtures/synthetic-qu-summary.csv"));

describe("QU Summary Report", () => {
  it("is detected by its first line only", () => {
    expect(isQuSummaryReport(bytes)).toBe(true);
    expect(isQuSummaryReport(new TextEncoder().encode("date,net_sales\n2026-11-01,10\n"))).toBe(false);
  });

  it("imports the whole range as one period and never splits it into days", () => {
    const { normalized: n, groups } = parseQuSummaryReport(bytes);
    expect(n.startDate).toBe("2026-11-01");
    expect(n.endDate).toBe("2026-11-15");
    expect(n.granularity).toBe("period");
    expect(n.netFoodSales!.toFixed(2)).toBe("18750.00");
    expect(n.netBeverageSales!.toFixed(2)).toBe("1200.00");
    expect(n.netOtherSales!.toFixed(2)).toBe("50.00");
    expect(n.netSales!.toFixed(2)).toBe("20000.00");
    expect(n.discounts.toFixed(2)).toBe("500.00");
    expect(n.refunds.toFixed(2)).toBe("40.00");
    expect(n.tax.toFixed(2)).toBe("1400.00");
    expect(n.tips.toFixed(2)).toBe("700.00");
    expect(n.giftCardSold.toFixed(2)).toBe("50.00");
    expect(n.warnings).toEqual([]);
    expect(groups.map((g) => g.name)).toEqual(["Baked Goods", "CinnaPacks", "Drinks", "Food", "No Item Group"]);
  });

  it("reads Total Checks Count, not force-closed or expired check counts", () => {
    expect(parseQuSummaryReport(bytes).normalized.checkCount).toBe(1000);
    const noChecks = new TextDecoder().decode(bytes).replace(/"Checks"[\s\S]*?"Removed Count","400"\n/, "");
    expect(parseQuSummaryReport(new TextEncoder().encode(noChecks)).normalized.checkCount).toBeNull();
    const orderLine = noChecks.replace('"","Net Sales","20000.00"', '"","Net Sales","20000.00"\n"","Order Count","1,600"');
    expect(parseQuSummaryReport(new TextEncoder().encode(orderLine)).normalized.checkCount).toBe(1600);
  });

  it("ignores employee and labor sections", () => {
    const { groups } = parseQuSummaryReport(bytes);
    expect(JSON.stringify(groups)).not.toContain("Synthetic Person");
  });

  it("buckets item groups", () => {
    expect(bucketForItemGroup("Drinks")).toBe("beverage");
    expect(bucketForItemGroup("Fountain Beverages")).toBe("beverage");
    expect(bucketForItemGroup("Baked Goods")).toBe("food");
    expect(bucketForItemGroup("No Item Group")).toBe("other");
  });

  it("warns when item groups do not add up to net sales", () => {
    const text = new TextDecoder().decode(bytes).replace('"Sales Food","17250.00"', '"Sales Food","17000.00"');
    expect(parseQuSummaryReport(new TextEncoder().encode(text)).normalized.warnings.join(" ")).toMatch(/do not match/);
  });

  it("rejects a report with no date range or no net sales", () => {
    const text = new TextDecoder().decode(bytes);
    expect(() => parseQuSummaryReport(new TextEncoder().encode(text.replace(/"Date From.*\n/, "")))).toThrow(/Date From/);
    expect(() => parseQuSummaryReport(new TextEncoder().encode(text.replace(/"","Net Sales","20000.00"\n/, "")))).toThrow(/Net Sales/);
  });
});

describe("QU Summary By Date Report", () => {
  // SYNTHETIC fixture shaped like a QU POS Summary By Date Report export.
  const byDate = new Uint8Array(readFileSync("tests/fixtures/synthetic-qu-summary-by-date.csv"));

  it("is detected, and becomes one daily period per day column, ignoring the Total column", () => {
    expect(isQuSummaryReport(byDate)).toBe(true);
    const days = parseQuSummaryReports(byDate);
    expect(days.map((d) => [d.normalized.startDate, d.normalized.endDate, d.normalized.granularity])).toEqual([
      ["2026-11-01", "2026-11-01", "daily"],
      ["2026-11-02", "2026-11-02", "daily"],
      ["2026-11-03", "2026-11-03", "daily"],
    ]);
    const [sun, mon, tue] = days.map((d) => d.normalized);
    expect([sun.netSales!.toFixed(2), sun.tips.toFixed(2), sun.discounts.toFixed(2), sun.refunds.toFixed(2), sun.tax.toFixed(2), sun.checkCount]).toEqual(["1000.00", "51.50", "100.00", "4.00", "70.00", 50]);
    expect([sun.netFoodSales!.toFixed(2), sun.netBeverageSales!.toFixed(2), sun.netOtherSales!.toFixed(2)]).toEqual(["950.00", "40.00", "10.00"]);
    expect([mon.netSales!.toFixed(2), mon.tips.toFixed(2)]).toEqual(["0.00", "0.00"]);
    expect([tue.tips.toFixed(2), tue.giftCardSold.toFixed(2), tue.checkCount]).toEqual(["88.25", "25.00", 95]);
    expect(days.flatMap((d) => d.normalized.warnings)).toEqual([]);
  });

  it("is refused by the single-period reader", () => {
    expect(() => parseQuSummaryReport(byDate)).toThrow(/one column per day/);
  });
});
