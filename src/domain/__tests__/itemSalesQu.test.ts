import { describe, expect, it } from "vitest";
import { parseCsvTable } from "../spreadsheets";
import { ITEM_SALES_COLUMNS, parseItemSalesTable, periodFromPreamble } from "@/server/services/itemSales";

// SYNTHETIC data shaped like a Qu POS "Product Mix Report" export.
const QU = [
  '"Product Mix Report"',
  '"Created on 03/20/2026 09:00 AM - (UTC-05:00) Eastern Time (New York)"',
  '"Date From: 03/01/2026 - Date To: 03/15/2026"',
  '"Employees: All"',
  '"Locations: All"',
  "Item Group,Item ID,Item Name,Portion Size,Tags,Quantity,Average Price,Item Sales,Discount,Service Charge,Tax,Voids Count,Gross Sales,Net Sales,% by Quantity,% by Item Sales,Tax Exempt",
  '"Test Food","","Totals","","","13","5.00","65.00","0.00","0.00","4.55","0","65.00","65.00","60","100","0.00"',
  '"Test Food","1001","Test Sandwich","","ItemType-Item","10","6.00","60.00","0.00","0.00","4.20","1","60.00","60.00","50","90","0.00"',
  '"Test Food","1002","Add Test Bacon","","ModType-Mod","3","1.67","5.00","0.00","0.00","0.35","0","5.00","5.00","10","10","0.00"',
  '"All Item Groups","","Totals","","","13","5.00","65.00","0.00","0.00","4.55","1","65.00","65.00","100","100","0.00"',
].join("\n");

describe("Qu POS product mix", () => {
  it("reads items, skips total rows, and takes the period from the heading", () => {
    const t = parseCsvTable(new TextEncoder().encode(QU), [...ITEM_SALES_COLUMNS, "item name", "quantity", "net sales"]);
    const p = parseItemSalesTable(t.headers, t.rows, t.firstRowNumber, periodFromPreamble(t.preamble));
    expect(p.startDate).toBe("2026-03-01");
    expect(p.endDate).toBe("2026-03-15");
    expect(p.rows.map((r) => [r.rawName, r.quantity, r.netSales, r.preparedVoids])).toEqual([
      ["Test Sandwich", "10", "60", "0"], // Qu "Voids Count" is not prepared waste
      ["Add Test Bacon", "3", "5", "0"],
    ]);
  });
});
