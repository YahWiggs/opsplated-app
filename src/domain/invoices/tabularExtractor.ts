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
}

const NUMERIC_LINE_FIELDS: LineFieldKey[] = ["quantityOrdered", "quantityReceived", "packSize", "unitPrice", "lineTotal", "catchWeight"];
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
    lineTotal: ["extended", "ext price", "extended price", "amount", "line total", "total price", "ext amount"],
    catchWeight: ["weight", "catch weight", "net weight", "actual weight"],
  },
  headerColumns: {
    vendorName: ["vendor", "vendor name", "supplier", "distributor"],
    invoiceNumber: ["invoice #", "invoice number", "invoice no", "invoice"],
    deliveryDate: ["delivery date", "invoice date", "ship date", "date"],
    subtotal: ["subtotal", "sub total"],
    tax: ["tax", "sales tax"],
    fees: ["fees", "fuel surcharge", "delivery fee", "freight"],
    discount: ["discount", "discounts"],
    total: ["invoice total", "total due", "grand total"],
  },
  summaryRowPatterns: [/^\s*(sub\s*total|total|tax|freight|fuel|delivery fee|discount)\b/i],
  dateFormat: "MDY",
};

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
    const rowNumber = firstRow + idx;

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
    if (!description && !sku) return; // blank row
    if (description && template.summaryRowPatterns?.some((p) => p.test(description)) && !sku) {
      // Summary row printed inside the table: use it as header evidence, never as a purchase line.
      const amount = get("lineTotal");
      const label = description.toLowerCase();
      const key: HeaderFieldKey | null = /sub\s*total/.test(label) ? "subtotal" : /^total/.test(label) ? "total" : /tax/.test(label) ? "tax" : /discount/.test(label) ? "discount" : /freight|fuel|delivery/.test(label) ? "fees" : null;
      if (key && amount && header[key].raw === null) {
        header[key] = field(amount, parseAmount(amount)?.toString() ?? null, rowNumber, lineCols.lineTotal ?? null);
      }
      return;
    }

    const make = (k: LineFieldKey): ExtractedField => {
      const raw = get(k);
      const col = lineCols[k] ?? null;
      if (raw === null) return field(null, null, rowNumber, col);
      const value = NUMERIC_LINE_FIELDS.includes(k) ? parseAmount(raw)?.toString() ?? null : raw;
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

  const total = header.total.value;
  return extractedInvoiceSchema.parse({
    extractor: `tabular:${template.id}`,
    extractorVersion: String(template.version),
    ...header,
    isCreditMemo: total !== null && total.startsWith("-"),
    lines,
  });
}
