import { describe, expect, it } from "vitest";
import { displayName, laborTotals, mapLaborHeaders, overtimePremium, parseClock, parseLaborRows } from "@/domain/labor/laborImport";
import { splitTips, TipSplitError } from "@/domain/labor/tips";

// All names and amounts are SYNTHETIC.

function rows(headers: string[], data: string[][]) {
  return data.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
}

describe("labor header mapping", () => {
  it("matches common export names regardless of case and punctuation", () => {
    const m = mapLaborHeaders(["Employee Name", "Job Title", "Business Date", "Reg. Hrs", "OT Hrs", "Pay Rate", "Gross Pay"]);
    expect(m).toMatchObject({ employee: "Employee Name", job: "Job Title", date: "Business Date", regular_hours: "Reg. Hrs", overtime_hours: "OT Hrs", hourly_rate: "Pay Rate", total_pay: "Gross Pay" });
  });
});

describe("parseLaborRows", () => {
  it("reads one row per shift and totals hours and pay", () => {
    const h = ["Employee", "Date", "Hours", "Rate", "Total Pay"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "12/14/2026", "7.5", "15", "112.50"], ["Jordan Test", "12/14/2026", "6", "14", "84"], ["Total", "", "13.5", "", "196.50"]]), 2, { startDate: null, endDate: null });
    expect(r.errors).toEqual([]);
    expect(r.entries).toHaveLength(2);
    expect(r.startDate).toBe("2026-12-14");
    const t = laborTotals(r.entries);
    expect(t.hours.toString()).toBe("13.5");
    expect(t.pay.toFixed(2)).toBe("196.50");
  });

  it("works out pay from hours and rate with overtime at 1.5x", () => {
    const h = ["Name", "Date", "Regular Hours", "Overtime Hours", "Hourly Rate"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "2026-12-15", "8", "2", "20"]]), 2, { startDate: null, endDate: null });
    expect(r.entries[0].totalPay!.toFixed(2)).toBe("220.00");
    expect(r.entries[0].warnings[0]).toMatch(/1.5/);
  });

  it("uses the upload's pay period when rows have no dates (payroll summary)", () => {
    const h = ["Employee", "Hours", "Gross Pay", "Employer Taxes"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "40", "$600.00", "45.90"], ["Jordan Test", "20", "300", "22.95"]]), 2, { startDate: "2026-12-01", endDate: "2026-12-15" });
    expect(r.errors).toEqual([]);
    expect(r.entries.map((e) => [e.startDate, e.endDate])).toEqual([["2026-12-01", "2026-12-15"], ["2026-12-01", "2026-12-15"]]);
    expect(laborTotals(r.entries).taxes.toFixed(2)).toBe("68.85");
  });

  it("asks for dates when there are none", () => {
    const h = ["Employee", "Hours", "Gross Pay"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "40", "600"]]), 2, { startDate: null, endDate: null });
    expect(r.errors[0].errors[0]).toMatch(/pay period/);
  });

  it("works out hours from clock in and out, across midnight, minus breaks", () => {
    const h = ["Employee", "Date", "Clock In", "Clock Out", "Break Minutes", "Rate"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "12/14/2026", "5:00 PM", "1:30 AM", "30", "16"]]), 2, { startDate: null, endDate: null });
    expect(r.errors).toEqual([]);
    expect(r.entries[0].regularHours.toString()).toBe("8");
  });

  it("carries a name down to later shifts but skips unnamed subtotal rows", () => {
    const h = ["Employee", "Date", "Hours", "Total Pay"];
    const r = parseLaborRows(
      h,
      rows(h, [["Alex Sample", "", "", ""], ["", "12/14/2026", "5", "75"], ["", "12/15/2026", "6", "90"], ["", "", "11", "165"], ["Jordan Test", "12/14/2026", "4", "56"]]),
      2,
      { startDate: null, endDate: null },
    );
    expect(r.entries.map((e) => e.employeeName)).toEqual(["Alex Sample", "Alex Sample", "Jordan Test"]);
    expect(laborTotals(r.entries).pay.toFixed(2)).toBe("221.00");
    expect(r.warnings.join(" ")).toMatch(/subtotal/);
  });

  it("joins first and last name columns", () => {
    const h = ["First Name", "Last Name", "Date", "Hours", "Wages"];
    const r = parseLaborRows(h, rows(h, [["Alex", "Sample", "2026-12-14", "3", "45"]]), 2, { startDate: null, endDate: null });
    expect(r.entries[0].employeeName).toBe("Alex Sample");
  });

  it("reports rows it cannot read", () => {
    const h = ["Employee", "Date", "Hours", "Total Pay"];
    const r = parseLaborRows(h, rows(h, [["Alex Sample", "not a date", "x", "10"]]), 2, { startDate: null, endDate: null });
    expect(r.entries).toHaveLength(0);
    expect(r.errors[0].row).toBe(2);
    expect(r.errors[0].errors).toHaveLength(2);
  });

  it("rejects files without a name column", () => {
    const h = ["Date", "Hours"];
    const r = parseLaborRows(h, rows(h, [["2026-12-14", "4"]]), 2, { startDate: null, endDate: null });
    expect(r.errors[0].errors[0]).toMatch(/employee name/);
  });

  it("turns Last, First and all-caps names into First Last", () => {
    expect(displayName("HERNDON, JESSICA ")).toBe("Jessica Herndon");
    expect(displayName("Cortez, Mauda")).toBe("Mauda Cortez");
    expect(displayName("O'NEIL-SMITH, ANN")).toBe("Ann O'Neil-Smith");
    expect(displayName("JT Richerson")).toBe("JT Richerson");
  });

  it("parses clock times", () => {
    expect(parseClock("12:15 AM")).toEqual({ date: null, minutes: 15 });
    expect(parseClock("12/14/2026 9:30 PM")).toEqual({ date: "2026-12-14", minutes: 21 * 60 + 30 });
    expect(parseClock("25:00")).toBeNull();
  });
});

describe("splitTips", () => {
  it("splits by hours in whole cents that add up exactly", () => {
    const r = splitTips("100.00", "hours", [{ staffId: "a", hours: "1" }, { staffId: "b", hours: "1" }, { staffId: "c", hours: "1" }]);
    expect(r.map((x) => x.amount.toFixed(2))).toEqual(["33.34", "33.33", "33.33"]);
  });

  it("weights by hours", () => {
    const r = splitTips("250.00", "hours", [{ staffId: "a", hours: "30" }, { staffId: "b", hours: "20" }]);
    expect(r.map((x) => x.amount.toFixed(2))).toEqual(["150.00", "100.00"]);
  });

  it("splits evenly ignoring hours", () => {
    const r = splitTips("85.01", "even", [{ staffId: "a", hours: "8" }, { staffId: "b" }]);
    expect(r.map((x) => x.amount.toFixed(2))).toEqual(["42.51", "42.50"]);
    expect(r[0].hours?.toString()).toBe("8");
  });

  it("gives nobody anything for zero hours, and refuses when nobody has hours", () => {
    const r = splitTips("10", "hours", [{ staffId: "a", hours: "4" }, { staffId: "b", hours: "0" }]);
    expect(r.map((x) => x.amount.toFixed(2))).toEqual(["10.00", "0.00"]);
    expect(() => splitTips("10", "hours", [{ staffId: "a", hours: "0" }])).toThrow(TipSplitError);
  });

  it("requires custom shares to add up to the pool", () => {
    expect(splitTips("50", "custom", [{ staffId: "a", amount: "30" }, { staffId: "b", amount: "20" }]).map((x) => x.amount.toFixed(2))).toEqual(["30.00", "20.00"]);
    expect(() => splitTips("50", "custom", [{ staffId: "a", amount: "30" }])).toThrow(/add up/);
  });

  it("rejects bad input", () => {
    expect(() => splitTips("10.005", "even", [{ staffId: "a" }])).toThrow(TipSplitError);
    expect(() => splitTips("10", "even", [])).toThrow(TipSplitError);
    expect(() => splitTips("10", "even", [{ staffId: "a" }, { staffId: "a" }])).toThrow(TipSplitError);
  });
});

describe("overtimePremium", () => {
  const premium = (row: Record<string, string>, regularHours: string, overtimeHours: string, hourlyRate: string | null, totalPay: string | null) =>
    overtimePremium(row, mapLaborHeaders(Object.keys(row)), { regularHours, overtimeHours, hourlyRate, totalPay }).toString();

  it("is what overtime hours were paid above the regular rate", () => {
    expect(premium({ "Regular Pay": "400", "Overtime Pay": "75" }, "40", "5", "10", "475")).toBe("25");
    expect(premium({ "Regular Pay": "400", "Overtime Pay": "75" }, "40", "5", null, "475")).toBe("25");
    expect(premium({ "Hourly Rate": "10", "Total Pay": "475" }, "40", "5", "10", "475")).toBe("25");
  });

  it("is zero without overtime, when overtime was already paid at the regular rate, or when the file does not say", () => {
    expect(premium({ "Total Pay": "400" }, "40", "0", "10", "400")).toBe("0");
    expect(premium({ "Total Pay": "450" }, "40", "5", "10", "450")).toBe("0");
    expect(premium({ "Total Pay": "475" }, "40", "5", null, "475")).toBe("0");
  });
});
