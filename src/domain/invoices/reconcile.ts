import { D, Decimal, ZERO, parseAmount, sum } from "../money";

/**
 * Review-time validation for an invoice draft. Produces issues that the
 * review screen highlights. Nothing here changes values.
 */

export type IssueSeverity = "error" | "warning";
export type IssueCode =
  | "missing_quantity"
  | "missing_unit_price"
  | "missing_line_total"
  | "line_arithmetic"
  | "missing_header"
  | "subtotal_mismatch"
  | "total_mismatch"
  | "unknown_sku"
  | "unit_mismatch"
  | "low_confidence"
  | "duplicate_document"
  | "duplicate_invoice_number";

export interface ReviewIssue {
  code: IssueCode;
  severity: IssueSeverity;
  message: string;
  lineNumber?: number;
  field?: string;
}

export interface DraftLine {
  lineNumber: number;
  sku: string | null;
  description: string | null;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  lineTotal: string | null;
  /** Catch-weight lines are priced per pound: weight × price is the line total. */
  catchWeight?: string | null;
  /** Lowest confidence across this line's fields, 0–1. */
  confidence?: number;
}

export interface DraftHeader {
  vendorId: string | null;
  invoiceNumber: string | null;
  deliveryDate: string | null;
  subtotal: string | null;
  tax: string | null;
  fees: string | null;
  discount: string | null;
  total: string | null;
}

export interface ReconcileOptions {
  /** Default $0.02 per spec. */
  tolerance?: Decimal.Value;
  /** Confidence below this is flagged. Default 0.85. */
  minConfidence?: number;
  /** SKU -> expected purchase unit, from saved vendor mappings. */
  knownSkus?: Map<string, { unit: string | null }>;
}

export interface ReconcileResult {
  issues: ReviewIssue[];
  computedSubtotal: Decimal;
  computedTotal: Decimal | null;
  /** True when no errors remain (warnings allowed). */
  balanced: boolean;
}

export function reconcileInvoice(header: DraftHeader, lines: DraftLine[], opts: ReconcileOptions = {}): ReconcileResult {
  const tolerance = D(opts.tolerance ?? "0.02");
  const minConfidence = opts.minConfidence ?? 0.85;
  const issues: ReviewIssue[] = [];

  for (const [field, label] of [
    ["vendorId", "Vendor"],
    ["invoiceNumber", "Invoice number"],
    ["deliveryDate", "Delivery date"],
    ["total", "Invoice total"],
  ] as const) {
    if (!header[field]) {
      issues.push({ code: "missing_header", severity: "error", field, message: `${label} is missing.` });
    }
  }

  const lineTotals: Decimal[] = [];
  for (const line of lines) {
    const qty = parseAmount(line.quantity);
    const price = parseAmount(line.unitPrice);
    const total = parseAmount(line.lineTotal);
    if (qty === null)
      issues.push({ code: "missing_quantity", severity: "error", lineNumber: line.lineNumber, field: "quantity", message: "Quantity is missing." });
    if (price === null)
      issues.push({ code: "missing_unit_price", severity: "error", lineNumber: line.lineNumber, field: "unitPrice", message: "Unit price is missing." });
    if (total === null) {
      issues.push({ code: "missing_line_total", severity: "error", lineNumber: line.lineNumber, field: "lineTotal", message: "Line total is missing." });
    } else {
      lineTotals.push(total);
    }
    if (qty !== null && price !== null && total !== null) {
      const weight = parseAmount(line.catchWeight ?? null);
      const expected = qty.times(price);
      const byWeight = weight !== null && weight.times(price).minus(total).abs().lte(tolerance);
      if (!byWeight && expected.minus(total).abs().gt(tolerance)) {
        issues.push({
          code: "line_arithmetic",
          severity: "warning",
          lineNumber: line.lineNumber,
          field: "lineTotal",
          message: `Quantity × price is ${expected.toFixed(2)}, but the line total is ${total.toFixed(2)}. Check for catch weight or a typo.`,
        });
      }
    }
    if (line.confidence !== undefined && line.confidence < minConfidence) {
      issues.push({ code: "low_confidence", severity: "warning", lineNumber: line.lineNumber, message: "Low extraction confidence. Compare with the document." });
    }
    if (opts.knownSkus) {
      const known = line.sku ? opts.knownSkus.get(line.sku) : undefined;
      if (!known) {
        issues.push({ code: "unknown_sku", severity: "warning", lineNumber: line.lineNumber, field: "sku", message: "New SKU. Map it to an ingredient and category." });
      } else if (known.unit && line.unit && known.unit.toLowerCase() !== line.unit.toLowerCase()) {
        issues.push({
          code: "unit_mismatch",
          severity: "warning",
          lineNumber: line.lineNumber,
          field: "unit",
          message: `Unit is ${line.unit}, but this SKU is usually ${known.unit}.`,
        });
      }
    }
  }

  const computedSubtotal = sum(lineTotals);
  const subtotal = parseAmount(header.subtotal);
  if (subtotal !== null && subtotal.minus(computedSubtotal).abs().gt(tolerance)) {
    issues.push({
      code: "subtotal_mismatch",
      severity: "error",
      field: "subtotal",
      message: `Lines add up to ${computedSubtotal.toFixed(2)}, but the subtotal says ${subtotal.toFixed(2)}.`,
    });
  }

  const total = parseAmount(header.total);
  const base = subtotal ?? computedSubtotal;
  const computedTotal = base
    .plus(parseAmount(header.tax) ?? ZERO)
    .plus(parseAmount(header.fees) ?? ZERO)
    .minus((parseAmount(header.discount) ?? ZERO).abs());
  if (total !== null && computedTotal.minus(total).abs().gt(tolerance)) {
    issues.push({
      code: "total_mismatch",
      severity: "error",
      field: "total",
      message: `Subtotal + tax + fees − discounts is ${computedTotal.toFixed(2)}, but the total says ${total.toFixed(2)}.`,
    });
  }

  return {
    issues,
    computedSubtotal,
    computedTotal: total === null ? null : computedTotal,
    balanced: !issues.some((i) => i.severity === "error"),
  };
}
