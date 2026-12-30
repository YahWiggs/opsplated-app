import { parseAmount } from "../money";
import {
  ExtractedField,
  ExtractedInvoice,
  ExtractedLine,
  emptyField,
  extractedInvoiceSchema,
} from "./types";

/**
 * Deterministic extractor for structured invoice exports (CSV or XLSX rows).
 * A mapping template says which column holds which field. Templates are
 * versioned per vendor (PFG, What Chefs Want, ...) and a generic fallback
 * guesses columns from common header names. Anything a template cannot
 * find stays null for the reviewer.
 */

export type LineFieldKey =
  | "sku"
  | "description"
  | "quantityOrdered"
  | "quantityReceived"
  | "unit"
  | "packSize"
  | "unitPrice"
  | "lineTotal"
  | "catchWeight";

export type HeaderFieldKey =
  | "vendorName"
  | "invoiceNumber"
  | "deliveryDate"
  | "subtotal"
  | "tax"
  | "fees"
  | "discount"
  | "total";

export interface MappingTemplate {
  id: string;
  version: number;
  /** Line column header (case-insensitive) for each field. */
  lineColumns: Partial<Record<LineFieldKey, string[]>>;
  /** Header values may live in repeated columns on every row (common in exports). */
  headerColumns: Partial<Record<HeaderFieldKey, string[]>>;
  /** Rows whose description matches these are summary rows, not purchase lines. */
  summaryRowPatterns?: RegExp[];
  dateFormat?: "MDY" | "YMD" | "DMY";
  /**
   * Vendor to suggest when the file never names its seller (some portals only
   * print the buyer). Offered at reduced confidence so the reviewer confirms it.
   */
  defaultVendorName?: string;
}

const NUMERIC_LINE_FIELDS: LineFieldKey[] = ["quantityOrdered", "quantityReceived", "unitPrice", "lineTotal", "catchWeight"];
const NUMERIC_HEADER_FIELDS: HeaderFieldKey[] = ["subtotal", "tax", "fees", "discount", "total"];

export const GENERIC_TEMPLATE: MappingTemplate = {
  id: "generic",
  version: 1,
  lineColumns: {
    sku: ["sku", "item #", "item number", "item no", "product #", "product code", "item code"],
    description: ["description", "item description", "product", "product description", "item"],
    quantityOrdered: ["qty ordered", "ordered", "quantity ordered", "ord qty"],
    quantityReceived: ["qty shipped", "shipped", "qty", "quantity", "qty received", "received", "ship qty"],
    unit: ["unit", "uom", "unit of measure", "u/m"],
    packSize: ["pack", "pack size", "pack/size", "case pack"],
    unitPrice: ["unit price", "price", "each price", "case price"],
    lineTotal: ["extended", "ext price", "ext. price", "extended price", "amount", "line total", "total price", "ext amount", "ext. amount"],
    catchWeight: ["weight", "catch weight", "net weight", "actual weight"],
  },
  headerColumns: {
    vendorName: ["vendor", "vendor name", "supplier", "distributor"],
    invoiceNumber: ["invoice #", "invoice number", "invoice no", "invoice"],
    deliveryDate: ["delivery date", "invoice date", "ship date", "date"],
    subtotal: ["subtotal", "sub total", "invoice subtotal"],
    tax: ["tax", "sales tax", "invoice total tax", "invoice tax", "total tax"],
    fees: ["fees", "fuel surcharge", "delivery fee", "freight", "invoice charges fees", "invoice fees"],
    discount: ["discount", "discounts", "invoice discount"],
    total: ["invoice total", "total due", "grand total"],
  },
  summaryRowPatterns: [/^\s*(sub\s*total|total|tax|freight|fuel|delivery fee|discount)\b/i],
  dateFormat: "MDY",
};

/**
 * Performance Foodservice "CustomerFirst" invoice export: one row per item,
 * many invoices per file, invoice header values repeated on every row.
 * "Customer OpCo" is the PFG operating company that sold the goods.
 */
export const PFG_TEMPLATE: MappingTemplate = {
  id: "pfg-customerfirst",
  version: 1,
  lineColumns: {
    sku: ["product #"],
    description: ["product description"],
    quantityOrdered: ["qty ordered"],
    quantityReceived: ["qty shipped"],
    unit: ["uom"],
    packSize: ["pack size"],
    unitPrice: ["unit price"],
    lineTotal: ["ext. price"],
    catchWeight: ["weight"],
  },
  headerColumns: {
    vendorName: ["customer opco"],
    invoiceNumber: ["invoice number"],
    deliveryDate: ["invoice date"],
    subtotal: ["invoice subtotal"],
    tax: ["invoice total tax"],
    fees: ["invoice charges fees"],
    discount: ["invoice discount"],
    total: ["invoice total"],
  },
  dateFormat: "MDY",
};

/**
 * C.H. Robinson produce portal "Order Detail" export: one order per file, the
 * web order number and delivery date printed above the table ("WEB ORDER: n",
 * "Delivery Date: m/d/yyyy"), a "Total" row under it, and a per-line SUBTOTAL
 * column. The file names only the buyer, so the vendor is suggested.
 */
export const CHR_TEMPLATE: MappingTemplate = {
  id: "chr-order-detail",
  version: 1,
  lineColumns: {
    sku: ["item"],
    description: ["description"],
    quantityReceived: ["qty"],
    unit: ["unit"],
    packSize: ["pack"],
    unitPrice: ["price"],
    lineTotal: ["subtotal"],
  },
  headerColumns: {
    invoiceNumber: ["web order"],
    deliveryDate: ["delivery date"],
  },
  summaryRowPatterns: [/^\s*(sub\s*total|total|tax|freight|fuel|delivery fee|discount)\b/i],
  dateFormat: "MDY",
  defaultVendorName: "C.H. Robinson",
};

const TEMPLATE_SIGNATURES: { template: MappingTemplate; requires: string[] }[] = [
  { template: PFG_TEMPLATE, requires: ["customer opco", "invoice number", "product #", "ext. price"] },
  { template: CHR_TEMPLATE, requires: ["qty", "item", "description", "unit", "pack", "price", "subtotal"] },
];

/**
 * When the spreadsheet reader last learned a new format. Files read before this
 * can be offered a re-read; bump it whenever a template is added or changed.
 */
export const TEMPLATES_UPDATED_AT = new Date("2026-12-17T23:00:00Z");

export const KNOWN_TEMPLATES: MappingTemplate[] = [GENERIC_TEMPLATE, PFG_TEMPLATE, CHR_TEMPLATE];

/** Pick a vendor template when the headers carry its signature, else the generic one. */
export function pickTemplate(headers: string[]): MappingTemplate {
  const have = new Set(headers.map(normalizeHeader));
  return TEMPLATE_SIGNATURES.find((t) => t.requires.every((h) => have.has(h)))?.template ?? GENERIC_TEMPLATE;
}

export type Row = Record<string, unknown>;

function normalizeHeader(h: string) {
  return h.trim().toLowerCase().replace(/\s+/g, " ");
}

function resolveColumns<K extends string>(headers: string[], spec: Partial<Record<K, string[]>>): Partial<Record<K, string>> {
  const byNorm = new Map(headers.map((h) => [normalizeHeader(h), h]));
  const used = new Set<string>();
  const out: Partial<Record<K, string>> = {};
  for (const key of Object.keys(spec) as K[]) {
    for (const candidate of spec[key] ?? []) {
      const actual = byNorm.get(normalizeHeader(candidate));
      if (actual && !used.has(actual)) {
        out[key] = actual;
        used.add(actual);
        break;
      }
    }
  }
  return out;
}

function cellToString(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  return s === "" ? null : s;
}

export function normalizeDate(raw: string, format: "MDY" | "YMD" | "DMY" = "MDY"): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y: number, mo: number, d: number;
  if (m) {
    [y, mo, d] = [+m[1], +m[2], +m[3]];
  } else {
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
    if (!m) return null;
    const a = +m[1], b = +m[2];
    y = +m[3];
    if (y < 100) y += 2000;
    if (format === "DMY") [d, mo] = [a, b];
    else [mo, d] = [a, b];
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1) return null;
  return `${y.toString().padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Weights are often printed with a unit, e.g. "158.54/lb" or "12.5 LB". Pounds and bare numbers only. */
export function parseWeight(raw: string): string | null {
  const m = raw.trim().match(/^(-?[\d,]*\.?\d+)\s*(?:\/?\s*(?:lb|lbs|#))?$/i);
  return m ? parseAmount(m[1])?.toString() ?? null : null;
}

function field(raw: string | null, value: string | null, row: number | null, column: string | null, page: number | null = null): ExtractedField {
  // Deterministic structured parsing: confident when the value parsed, zero when it did not.
  const confidence = raw === null ? 0 : value === null ? 0.2 : 1;
  return { raw, value, confidence, source: { page, row, column } };
}

export interface TabularInput {
  rows: Row[];
  headers: string[];
  /** Header values found outside the table (e.g. XLSX cells above it). */
  headerHints?: Partial<Record<HeaderFieldKey, { raw: string; row: number | null; column: string | null }>>;
  /** First data row number in the source file, for provenance. Default 2 (row 1 = headers). */
  firstRowNumber?: number;
  /** Source row number of each row, when rows are not contiguous (one invoice out of a multi-invoice file). */
  rowNumbers?: number[];
}

export function extractTabularInvoice(input: TabularInput, template: MappingTemplate = GENERIC_TEMPLATE): ExtractedInvoice {
  const lineCols = resolveColumns<LineFieldKey>(input.headers, template.lineColumns);
  const headerCols = resolveColumns<HeaderFieldKey>(input.headers, template.headerColumns);
  const firstRow = input.firstRowNumber ?? 2;

  const header: Record<HeaderFieldKey, ExtractedField> = {
    vendorName: emptyField(), invoiceNumber: emptyField(), deliveryDate: emptyField(), subtotal: emptyField(),
    tax: emptyField(), fees: emptyField(), discount: emptyField(), total: emptyField(),
  };

  const normalizeHeaderValue = (key: HeaderFieldKey, raw: string): string | null => {
    if (NUMERIC_HEADER_FIELDS.includes(key)) return parseAmount(raw)?.toString() ?? null;
    if (key === "deliveryDate") return normalizeDate(raw, template.dateFormat);
    return raw;
  };

  for (const [key, hint] of Object.entries(input.headerHints ?? {}) as [HeaderFieldKey, { raw: string; row: number | null; column: string | null }][]) {
    header[key] = field(hint.raw, normalizeHeaderValue(key, hint.raw), hint.row, hint.column);
  }

  const lines: ExtractedLine[] = [];
  input.rows.forEach((row, idx) => {
    const rowNumber = input.rowNumbers?.[idx] ?? firstRow + idx;

    // Repeated header columns: take the first non-empty value; flag conflicts by lowering confidence.
    for (const key of Object.keys(headerCols) as HeaderFieldKey[]) {
      const col = headerCols[key]!;
      const raw = cellToString(row[col]);
      if (raw === null) continue;
      if (header[key].raw === null) {
        header[key] = field(raw, normalizeHeaderValue(key, raw), rowNumber, col);
      } else if (header[key].raw !== raw) {
        header[key] = { ...header[key], confidence: Math.min(header[key].confidence, 0.3) };
      }
    }

    const get = (k: LineFieldKey) => {
      const col = lineCols[k];
      return col ? cellToString(row[col]) : null;
    };
    const description = get("description");
    const sku = get("sku");
    // Summary rows ("Total 190.57") may put their label in any column, e.g. under PRICE.
    const summaryLabel =
      !sku && template.summaryRowPatterns
        ? (description ? [description] : Object.values(row).map(cellToString)).find(
            (c): c is string => !!c && c.length <= 40 && template.summaryRowPatterns!.some((p) => p.test(c)),
          ) ?? null
        : null;
    if (!description && !sku && !summaryLabel) return; // blank row
    if (summaryLabel) {
      // Summary row printed inside the table: use it as header evidence, never as a purchase line.
      const amount = get("lineTotal");
      const label = summaryLabel.toLowerCase();
      const key: HeaderFieldKey | null = /sub\s*total/.test(label) ? "subtotal" : /^total/.test(label) ? "total" : /tax/.test(label) ? "tax" : /discount/.test(label) ? "discount" : /freight|fuel|delivery/.test(label) ? "fees" : null;
      if (key && amount && header[key].raw === null) {
        header[key] = field(amount, parseAmount(amount)?.toString() ?? null, rowNumber, lineCols.lineTotal ?? null);
      }
      return;
    }

    const make = (k: LineFieldKey): ExtractedField => {
      const raw = get(k);
      const col = lineCols[k] ?? null;
      // "~" is a placeholder some portals print in empty unit cells.
      if (raw === null || (k === "unit" && raw === "~")) return field(null, null, rowNumber, col);
      const value = k === "catchWeight" ? parseWeight(raw) : NUMERIC_LINE_FIELDS.includes(k) ? parseAmount(raw)?.toString() ?? null : raw;
      return field(raw, value, rowNumber, col);
    };
    const lineTotal = make("lineTotal");
    lines.push({
      lineNumber: lines.length + 1,
      sku: make("sku"),
      description: make("description"),
      quantityOrdered: make("quantityOrdered"),
      quantityReceived: make("quantityReceived"),
      unit: make("unit"),
      packSize: make("packSize"),
      unitPrice: make("unitPrice"),
      lineTotal,
      catchWeight: make("catchWeight"),
      isCredit: lineTotal.value !== null && lineTotal.value.startsWith("-"),
    });
  });

  if (header.vendorName.raw === null && template.defaultVendorName) {
    header.vendorName = { raw: template.defaultVendorName, value: template.defaultVendorName, confidence: 0.6, source: { page: null, row: null, column: null } };
  }

  const total = header.total.value;
  return extractedInvoiceSchema.parse({
    extractor: `tabular:${template.id}`,
    extractorVersion: String(template.version),
    ...header,
    isCreditMemo: total !== null && total.startsWith("-"),
    lines,
  });
}

/** Most invoices one file may be split into. */
export const MAX_INVOICES_PER_FILE = 500;

export class TooManyInvoicesError extends Error {}

/**
 * Extract every invoice in a tabular export. Vendor portals often export many
 * invoices in one file with the invoice number repeated on each row; those
 * rows are grouped by invoice number (in file order) and each group becomes
 * its own draft. A file with one invoice number (or none) is one draft.
 */
export function extractTabularInvoices(input: TabularInput, template: MappingTemplate = pickTemplate(input.headers)): ExtractedInvoice[] {
  const invoiceCol = resolveColumns<HeaderFieldKey>(input.headers, template.headerColumns).invoiceNumber;
  const firstRow = input.firstRowNumber ?? 2;
  if (!invoiceCol) return [extractTabularInvoice(input, template)];

  const groups = new Map<string, { rows: Row[]; rowNumbers: number[] }>();
  let current: string | null = null;
  input.rows.forEach((row, idx) => {
    const number = cellToString(row[invoiceCol]) ?? current; // rows without a number belong to the invoice above
    if (number === null) return;
    current = number;
    let g = groups.get(number);
    if (!g) groups.set(number, (g = { rows: [], rowNumbers: [] }));
    g.rows.push(row);
    g.rowNumbers.push(input.rowNumbers?.[idx] ?? firstRow + idx);
  });
  if (groups.size <= 1) return [extractTabularInvoice(input, template)];
  if (groups.size > MAX_INVOICES_PER_FILE) {
    throw new TooManyInvoicesError(`This file has ${groups.size} invoices. Split it into files of ${MAX_INVOICES_PER_FILE} or fewer.`);
  }
  return [...groups.values()].map((g) => extractTabularInvoice({ ...input, rows: g.rows, rowNumbers: g.rowNumbers }, template));
}
