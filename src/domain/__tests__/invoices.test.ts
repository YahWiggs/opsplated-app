import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { documentHash, findDuplicate, invoiceIdentityKey } from "../invoices/duplicates";
import { reconcileInvoice, DraftHeader, DraftLine } from "../invoices/reconcile";
import { extractTabularInvoice, extractTabularInvoices, normalizeDate, parseWeight, pickTemplate } from "../invoices/tabularExtractor";
import { canTransition } from "../invoices/types";
import { parseAmount } from "../money";

// SYNTHETIC fixture: a made-up broadline-distributor style CSV. Not a real PFG export.
const SYNTHETIC_CSV = `Invoice #,Invoice Date,Vendor,Item #,Description,Pack/Size,Qty Shipped,UOM,Unit Price,Extended
00123-45,12/08/2026,SYNTHETIC BROADLINE,100234,HAM SMOKED SLICED,2/6 LB,2,CS,58.40,116.80
00123-45,12/08/2026,SYNTHETIC BROADLINE,200871,BREAD SOURDOUGH LOAF,12 CT,3,CS,24.15,72.45
00123-45,12/08/2026,SYNTHETIC BROADLINE,330019,BRISKET CHOICE (CATCH WT),1 CS,1,CS,4.89,72.37
00123-45,12/08/2026,SYNTHETIC BROADLINE,990001,CREDIT - DAMAGED BREAD,12 CT,-1,CS,24.15,(24.15)
,,,,Subtotal,,,,,237.47
,,,,Fuel Surcharge,,,,,4.95
,,,,Total,,,,,242.42
`;

function parseCsv(text: string) {
  const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true });
  return { rows: parsed.data, headers: parsed.meta.fields ?? [] };
}

describe("tabular extractor (generic template)", () => {
  const inv = extractTabularInvoice(parseCsv(SYNTHETIC_CSV));

  it("reads header fields with provenance", () => {
    expect(inv.invoiceNumber.value).toBe("00123-45");
    expect(inv.invoiceNumber.source.row).toBe(2);
    expect(inv.deliveryDate.value).toBe("2026-12-08");
    expect(inv.vendorName.value).toBe("SYNTHETIC BROADLINE");
  });

  it("keeps summary rows out of purchase lines", () => {
    expect(inv.lines).toHaveLength(4);
    expect(inv.subtotal.value).toBe("237.47");
    expect(inv.fees.value).toBe("4.95");
    expect(inv.total.value).toBe("242.42");
  });

  it("keeps raw values and flags credit lines", () => {
    const credit = inv.lines[3];
    expect(credit.lineTotal.raw).toBe("(24.15)");
    expect(credit.lineTotal.value).toBe("-24.15");
    expect(credit.isCredit).toBe(true);
  });

  it("never invents a missing value", () => {
    const noPrice = extractTabularInvoice(parseCsv("Item #,Description,Qty,Extended\n1,THING,2,\n"));
    expect(noPrice.lines[0].unitPrice.value).toBeNull();
    expect(noPrice.lines[0].lineTotal.value).toBeNull();
    expect(noPrice.total.value).toBeNull();
  });

  it("reconciles to the source total", () => {
    const header: DraftHeader = {
      vendorId: "v1",
      invoiceNumber: inv.invoiceNumber.value,
      deliveryDate: inv.deliveryDate.value,
      subtotal: inv.subtotal.value,
      tax: inv.tax.value,
      fees: inv.fees.value,
      discount: inv.discount.value,
      total: inv.total.value,
    };
    const lines: DraftLine[] = inv.lines.map((l) => ({
      lineNumber: l.lineNumber,
      sku: l.sku.value,
      description: l.description.value,
      quantity: l.quantityReceived.value,
      unit: l.unit.value,
      unitPrice: l.unitPrice.value,
      lineTotal: l.lineTotal.value,
    }));
    const r = reconcileInvoice(header, lines);
    expect(r.balanced).toBe(true);
    expect(r.computedSubtotal.toFixed(2)).toBe("237.47");
    // Catch-weight brisket: 1 × 4.89 ≠ 72.37, so it is flagged for review (warning only).
    expect(r.issues.filter((i) => i.code === "line_arithmetic").map((i) => i.lineNumber)).toEqual([3]);
  });
});

describe("reconciliation", () => {
  const header: DraftHeader = {
    vendorId: "v1", invoiceNumber: "A1", deliveryDate: "2026-12-01",
    subtotal: "100.00", tax: "8.25", fees: "5.00", discount: "3.00", total: "110.25",
  };
  const lines: DraftLine[] = [
    { lineNumber: 1, sku: "1", description: "x", quantity: "2", unit: "CS", unitPrice: "25.00", lineTotal: "50.00" },
    { lineNumber: 2, sku: "2", description: "y", quantity: "1", unit: "CS", unitPrice: "50.00", lineTotal: "50.00" },
  ];

  it("balances subtotal + tax + fees − discount = total", () => {
    expect(reconcileInvoice(header, lines).balanced).toBe(true);
  });
  it("accepts differences within the $0.02 tolerance", () => {
    expect(reconcileInvoice({ ...header, total: "110.27" }, lines).balanced).toBe(true);
  });
  it("rejects differences beyond the tolerance", () => {
    const r = reconcileInvoice({ ...header, total: "110.28" }, lines);
    expect(r.balanced).toBe(false);
    expect(r.issues.some((i) => i.code === "total_mismatch")).toBe(true);
  });
  it("flags a missing quantity as an error", () => {
    const r = reconcileInvoice(header, [{ ...lines[0], quantity: null }, lines[1]]);
    expect(r.issues.some((i) => i.code === "missing_quantity" && i.lineNumber === 1)).toBe(true);
    expect(r.balanced).toBe(false);
  });
  it("flags unknown SKUs and unit mismatches against saved mappings", () => {
    const known = new Map([["1", { unit: "EA" }]]);
    const r = reconcileInvoice(header, lines, { knownSkus: known });
    expect(r.issues.find((i) => i.code === "unit_mismatch")?.lineNumber).toBe(1);
    expect(r.issues.find((i) => i.code === "unknown_sku")?.lineNumber).toBe(2);
  });
  it("requires vendor, number, date and total", () => {
    const r = reconcileInvoice({ ...header, invoiceNumber: null }, lines);
    expect(r.balanced).toBe(false);
  });
});

describe("duplicates", () => {
  it("normalizes invoice numbers vendors print differently", () => {
    const a = invoiceIdentityKey({ organizationId: "o", locationId: "l", vendorId: "v", invoiceNumber: "00123-45" });
    const b = invoiceIdentityKey({ organizationId: "o", locationId: "l", vendorId: "v", invoiceNumber: "123 45" });
    expect(a).toBe(b);
  });
  it("detects the same file and the same invoice number", () => {
    const hash = documentHash(new TextEncoder().encode(SYNTHETIC_CSV));
    const existing = [{ id: "inv1", identityKey: "o:l:v:12345", documentHash: hash, status: "posted" }];
    expect(findDuplicate({ documentHash: hash, identityKey: null }, existing).reason).toBe("same_file");
    expect(findDuplicate({ documentHash: "other", identityKey: "o:l:v:12345" }, existing).reason).toBe("same_invoice_number");
    expect(findDuplicate({ documentHash: "other", identityKey: "o:l:v:999" }, existing).duplicateOf).toBeNull();
  });
  it("ignores failed uploads", () => {
    expect(findDuplicate({ documentHash: "h", identityKey: null }, [{ id: "x", identityKey: "k", documentHash: "h", status: "failed" }]).duplicateOf).toBeNull();
  });
});

describe("status transitions", () => {
  it("posted invoices can only be reopened for review (with reversals), never edited in place", () => {
    expect(canTransition("posted", "approved")).toBe(false);
    expect(canTransition("posted", "needs_review")).toBe(true);
  });
  it("cannot skip review", () => {
    expect(canTransition("extracting", "approved")).toBe(false);
    expect(canTransition("uploaded", "posted")).toBe(false);
  });
});

describe("parsing helpers", () => {
  it("parses accounting amounts", () => {
    expect(parseAmount("$1,234.50")?.toString()).toBe("1234.5");
    expect(parseAmount("(12.00)")?.toString()).toBe("-12");
    expect(parseAmount("12.00-")?.toString()).toBe("-12");
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount("")).toBeNull();
  });
  it("parses dates strictly", () => {
    expect(normalizeDate("12/8/26")).toBe("2026-12-08");
    expect(normalizeDate("2026-02-30")).toBeNull();
    expect(normalizeDate("8/12/2026", "DMY")).toBe("2026-12-08");
  });
});

// SYNTHETIC fixture shaped like a multi-invoice distributor portal export (made-up values).
describe("multi-invoice exports", () => {
  const text = readFileSync("tests/fixtures/synthetic-pfg-style-export.csv", "utf8");
  const { rows, headers } = parseCsv(text);
  const all = extractTabularInvoices({ rows, headers });

  it("recognizes the export format", () => {
    expect(pickTemplate(headers).id).toBe("pfg-customerfirst");
  });

  it("splits one file into one draft per invoice number, in file order", () => {
    expect(all.map((i) => i.invoiceNumber.value)).toEqual(["900001", "900002", "900003"]);
    expect(all.map((i) => i.lines.length)).toEqual([2, 1, 1]);
  });

  it("keeps each invoice's own header totals and source rows", () => {
    const [a, b, c] = all;
    expect(a.total.value).toBe("187.3");
    expect(a.subtotal.value).toBe("180.25");
    expect(a.fees.value).toBe("4.95");
    expect(a.tax.value).toBe("2.1");
    expect(a.vendorName.value).toBe("Synthetic Foodservice East");
    expect(a.deliveryDate.value).toBe("2026-11-03");
    expect(b.total.value).toBe("232.8");
    expect(b.lines[0].lineNumber).toBe(1);
    expect(b.lines[0].sku.source.row).toBe(4);
    expect(c.isCreditMemo).toBe(true);
    expect(c.lines[0].lineTotal.value).toBe("-60");
  });

  it("reads line totals and catch weights printed with a unit", () => {
    const brisket = all[0].lines[1];
    expect(brisket.lineTotal.value).toBe("120.25");
    expect(brisket.catchWeight?.value).toBe("37");
    expect(parseWeight("158.54/lb")).toBe("158.54");
    expect(parseWeight("12.5 LB")).toBe("12.5");
    expect(parseWeight("2 kg")).toBeNull();
  });

  it("balances every split invoice, catch weight included", () => {
    for (const inv of all) {
      const rec = reconcileInvoice(
        { vendorId: "v", invoiceNumber: inv.invoiceNumber.value, deliveryDate: inv.deliveryDate.value, subtotal: inv.subtotal.value, tax: inv.tax.value, fees: inv.fees.value, discount: inv.discount.value, total: inv.total.value },
        inv.lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku.value, description: l.description.value, quantity: l.quantityReceived.value, unit: l.unit.value, unitPrice: l.unitPrice.value, lineTotal: l.lineTotal.value, catchWeight: l.catchWeight?.value ?? null })),
      );
      expect(rec.issues).toEqual([]);
    }
  });

  it("treats a single-invoice file as one draft", () => {
    expect(extractTabularInvoices(parseCsv(SYNTHETIC_CSV))).toHaveLength(1);
  });
});

describe("C.H. Robinson order detail (synthetic)", () => {
  it("reads lines, order number, delivery date and the Total row", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Order Detail");
    const put = (r: number, vals: (string | number | null)[]) => vals.forEach((v, i) => v !== null && (ws.getCell(r, i + 1).value = v));
    put(5, ["Synthetic Cafe - Test St", null, null, null, null, null, null, "WEB ORDER: 700001"]);
    put(6, ["1 Test St", null, null, null, null, null, null, "Order Date: 3/1/2026 9:00:00 AM"]);
    put(7, ["Testville, GA 30000", null, null, null, null, null, null, "Delivery Date: 3/2/2026"]);
    put(10, [" ", "QTY", "ITEM", "DESCRIPTION", "UNIT", "PACK", "PRICE", "SUBTOTAL"]);
    put(11, ["", 2, "10001", "TEST TOMATO 25LB", "~", "", "$10.50", "21.00"]);
    put(12, ["", 1, "10002", "TEST LETTUCE, 4/5 LB", "~", "5LB", "$8.25", "8.25"]);
    put(13, [null, 3, null, null, null, null, "Total", "29.25"]);
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const { extractInvoiceDocument } = await import("@/server/jobs");
    const { extractions, note } = await extractInvoiceDocument(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(note).toBeNull();
    expect(extractions).toHaveLength(1);
    const x = extractions[0];
    expect(x.extractor).toBe("tabular:chr-order-detail");
    expect(x.invoiceNumber.value).toBe("700001");
    expect(x.deliveryDate.value).toBe("2026-03-02");
    expect(x.total.value).toBe("29.25");
    expect(x.vendorName.value).toBe("C.H. Robinson");
    expect(x.vendorName.confidence).toBeLessThan(1);
    expect(x.lines.map((l) => [l.sku.value, l.quantityReceived.value, l.unit.value, l.packSize.value, l.unitPrice.value, l.lineTotal.value])).toEqual([
      ["10001", "2", null, null, "10.5", "21"],
      ["10002", "1", null, "5LB", "8.25", "8.25"],
    ]);
  });
});
