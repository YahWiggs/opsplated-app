import { createHash } from "node:crypto";

/** SHA-256 of the original upload bytes. Identical files are blocked at upload. */
export function documentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Normalized key for "same invoice uploaded as a different file" detection:
 * organization + location + vendor + invoice number, ignoring case, spaces,
 * dashes and leading zeros that vendors print inconsistently.
 */
export function invoiceIdentityKey(parts: {
  organizationId: string;
  locationId: string;
  vendorId: string;
  invoiceNumber: string;
}): string {
  const num = parts.invoiceNumber
    .toUpperCase()
    .replace(/[\s\-_/#.]/g, "")
    .replace(/^0+(?=.)/, "");
  return [parts.organizationId, parts.locationId, parts.vendorId, num].join(":");
}

export interface ExistingInvoiceRef {
  id: string;
  identityKey: string;
  documentHash: string;
  status: string;
}

export interface DuplicateCheck {
  duplicateOf: string | null;
  reason: "same_file" | "same_invoice_number" | null;
}

export function findDuplicate(
  candidate: { documentHash: string; identityKey: string | null },
  existing: ExistingInvoiceRef[],
): DuplicateCheck {
  const live = existing.filter((e) => e.status !== "failed");
  const sameFile = live.find((e) => e.documentHash === candidate.documentHash);
  if (sameFile) return { duplicateOf: sameFile.id, reason: "same_file" };
  if (candidate.identityKey) {
    const sameNumber = live.find((e) => e.identityKey === candidate.identityKey);
    if (sameNumber) return { duplicateOf: sameNumber.id, reason: "same_invoice_number" };
  }
  return { duplicateOf: null, reason: null };
}
