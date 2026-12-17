import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { invoiceLines, invoices } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { runPendingJobs } from "@/server/jobs";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { approveAndPostInvoice, getInvoiceForReview, rereadInvoiceDocument, saveInvoiceReview, uploadInvoiceDocument } from "@/server/services/invoices";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;
const csv = readFileSync("tests/fixtures/synthetic-pfg-style-export.csv");

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const u = await createUser(db, "Owner M");
  const org = await createOrganizationWithLocation(db, u, {
    organizationName: "Synthetic Multi Co",
    locationName: "Test St",
    timezone: "America/New_York",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: false,
  });
  owner = await resolveLocationAccess(db, u, org.location.id);
});

afterAll(async () => close());

async function fileInvoices(documentId: string) {
  return db.select().from(invoices).where(eq(invoices.documentId, documentId));
}

describe("multi-invoice upload", () => {
  let documentId: string;

  it("creates one draft per invoice in the file", async () => {
    const first = await uploadInvoiceDocument(db, storage, owner, { bytes: csv, name: "export.csv" });
    documentId = first.documentId;
    await runPendingJobs(db, storage);
    const all = await fileInvoices(documentId);
    expect(all.map((i) => i.invoiceNumber).sort()).toEqual(["900001", "900002", "900003"]);
    expect(all.every((i) => i.status === "needs_review")).toBe(true);
    const byNumber = new Map(all.map((i) => [i.invoiceNumber, i]));
    expect(byNumber.get("900001")!.total).toBe("187.3000");
    expect(byNumber.get("900003")!.isCreditMemo).toBe(true);
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, byNumber.get("900001")!.id));
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.sku === "5002")!.catchWeight).toBe("37.000000");

    const view = await getInvoiceForReview(db, storage, owner, byNumber.get("900002")!.id);
    expect(view.document.invoiceCount).toBe(3);
    expect(view.reconciliation.issues.filter((i) => i.severity === "error").map((i) => i.code)).toEqual(["missing_header"]); // vendor not chosen yet
  });

  it("reads the file again, replacing the drafts", async () => {
    const before = await fileInvoices(documentId);
    const res = await rereadInvoiceDocument(db, owner, before[1].id);
    expect(res.discarded).toBe(3);
    expect(await fileInvoices(documentId)).toHaveLength(1);
    await runPendingJobs(db, storage);
    const after = await fileInvoices(documentId);
    expect(after.map((i) => i.invoiceNumber).sort()).toEqual(["900001", "900002", "900003"]);
  });

  it("refuses to re-read once an invoice from the file is approved", async () => {
    const all = await fileInvoices(documentId);
    const target = all.find((i) => i.invoiceNumber === "900002")!;
    const view = await getInvoiceForReview(db, storage, owner, target.id);
    const saved = await saveInvoiceReview(db, owner, target.id, {
      expectedVersion: view.invoice.version,
      vendorId: null,
      newVendorName: view.invoice.vendorNameRaw,
      invoiceNumber: view.invoice.invoiceNumber,
      deliveryDate: view.invoice.deliveryDate,
      subtotal: view.invoice.subtotal,
      tax: view.invoice.tax,
      fees: view.invoice.fees,
      discount: view.invoice.discount,
      total: view.invoice.total,
      isCreditMemo: view.invoice.isCreditMemo,
      lines: view.lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize, unitPrice: l.unitPrice, lineTotal: l.lineTotal, category: "beverage" })),
    });
    // Choosing the vendor once links the other drafts read with the same vendor name.
    const others = (await fileInvoices(documentId)).filter((i) => i.id !== target.id);
    expect(others.every((i) => i.vendorId === saved.vendorId && i.identityKey && i.status === "needs_review")).toBe(true);
    await approveAndPostInvoice(db, owner, target.id, { expectedVersion: saved.version });
    await expect(rereadInvoiceDocument(db, owner, all[0].id)).rejects.toBeInstanceOf(AppError);
    expect(await fileInvoices(documentId)).toHaveLength(3);
  });
});
