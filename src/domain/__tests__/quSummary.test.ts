import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bucketForItemGroup, isQuSummaryReport, parseQuSummaryReport } from "../sales/quSummary";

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
