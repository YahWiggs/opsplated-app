import { z } from "zod";
import { SPEND_CATEGORIES } from "../costEngine";

/**
 * Extraction output contract. Every extractor (CSV/XLSX template, PDF text,
 * OCR/AI) must return data that validates against this schema. Extractors
 * never post records; they only produce a draft for human review.
 *
 * Every field keeps the raw string exactly as it appeared in the document,
 * where it came from, and the extractor's confidence. A missing value stays
 * null — extractors must never invent quantities or prices.
 */

export const provenanceSchema = z.object({
  page: z.number().int().positive().nullable(),
  row: z.number().int().nonnegative().nullable(),
  column: z.string().nullable(),
});
export type Provenance = z.infer<typeof provenanceSchema>;

export const extractedFieldSchema = z.object({
  raw: z.string().nullable(),
  /** Normalized value as a string (decimals as plain strings, dates as YYYY-MM-DD). */
  value: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  source: provenanceSchema,
});
export type ExtractedField = z.infer<typeof extractedFieldSchema>;

export const extractedLineSchema = z.object({
  lineNumber: z.number().int().positive(),
  sku: extractedFieldSchema,
  description: extractedFieldSchema,
  quantityOrdered: extractedFieldSchema,
  quantityReceived: extractedFieldSchema,
  unit: extractedFieldSchema,
  packSize: extractedFieldSchema,
  unitPrice: extractedFieldSchema,
  lineTotal: extractedFieldSchema,
  /** Catch-weight items: actual received weight. */
  catchWeight: extractedFieldSchema.optional(),
  isCredit: z.boolean().default(false),
});
export type ExtractedLine = z.infer<typeof extractedLineSchema>;

export const extractedInvoiceSchema = z.object({
  extractor: z.string(),
  extractorVersion: z.string(),
  vendorName: extractedFieldSchema,
  invoiceNumber: extractedFieldSchema,
  deliveryDate: extractedFieldSchema,
  subtotal: extractedFieldSchema,
  tax: extractedFieldSchema,
  fees: extractedFieldSchema,
  discount: extractedFieldSchema,
  total: extractedFieldSchema,
  isCreditMemo: z.boolean().default(false),
  lines: z.array(extractedLineSchema),
});
export type ExtractedInvoice = z.infer<typeof extractedInvoiceSchema>;

export const spendCategorySchema = z.enum(SPEND_CATEGORIES);

/** Invoice lifecycle from spec section 5. */
export const INVOICE_STATUSES = [
  "uploaded",
  "extracting",
  "needs_review",
  "approved",
  "posted",
  "failed",
  "duplicate",
  "deleted",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

const TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  uploaded: ["extracting", "duplicate", "failed"],
  extracting: ["needs_review", "duplicate", "failed"],
  needs_review: ["approved", "duplicate", "failed"],
  approved: ["posted", "needs_review", "deleted"],
  posted: ["needs_review", "deleted"], // reopen or delete: both post reversals first
  failed: ["extracting"], // retry
  duplicate: ["needs_review"], // manager-approved exception
  deleted: [], // kept only so the ledger rows it reversed still point somewhere
};

export function canTransition(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: InvoiceStatus, to: InvoiceStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invoice cannot move from ${from} to ${to}.`);
  }
}

export function emptyField(): ExtractedField {
  return { raw: null, value: null, confidence: 0, source: { page: null, row: null, column: null } };
}
