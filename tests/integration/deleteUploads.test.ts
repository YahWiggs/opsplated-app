import { and, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { documents, invoices, itemSalesImports, laborReports, memberships, priceHistory, purchasePostings, salesPeriods, salesReports } from "@/db/schema";
import { D } from "@/domain/money";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { runPendingJobs } from "@/server/jobs";
import { approveAndPostInvoice, deleteInvoiceUpload, getInvoiceForReview, listInvoices, saveInvoiceReview, uploadInvoiceDocument } from "@/server/services/invoices";
import { approveItemSales, deleteItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { approveLaborReport, deleteLaborReport, importLaborFile, laborSummary } from "@/server/services/labor";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { approveSalesReport, deleteSalesReport, importSalesFile, salesTotals } from "@/server/services/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;
let lead: LocationContext;

async function expectAppError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected AppError ${code}`);
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner D");
  const l = await createUser(db, "Lead D");
  const org = await createOrganizationWithLocation(db, a, {
    organizationName: "Synthetic Delete Co",
    locationName: "Oak St",
    timezone: "America/New_York",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: false,
  });
  await db.insert(memberships).values({ userId: l, organizationId: org.organization.id, locationId: org.location.id, role: "shift_lead" });
  owner = await resolveLocationAccess(db, a, org.location.id);
  lead = await resolveLocationAccess(db, l, org.location.id);
});

afterAll(async () => close());

describe("deleting an approved invoice upload", () => {
  const bytes = readFileSync("tests/fixtures/synthetic-broadline-invoice.csv");
  let invoiceId: string;
  let documentId: string;

  it("posts the invoice first", async () => {
    const up = await uploadInvoiceDocument(db, storage, owner, { bytes, name: "broadline.csv" });
    documentId = up.documentId;
    await runPendingJobs(db, storage);
    const [inv] = await db.select().from(invoices).where(eq(invoices.documentId, documentId));
    invoiceId = inv.id;
    const view = await getInvoiceForReview(db, storage, owner, inv.id);
    const saved = await saveInvoiceReview(db, owner, inv.id, {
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
      lines: view.lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize, unitPrice: l.unitPrice, lineTotal: l.lineTotal, category: "food" })),
    });
    const posted = await approveAndPostInvoice(db, owner, inv.id, { expectedVersion: saved.version });
    expect(posted.status).toBe("posted");
    const rows = await db.select().from(purchasePostings).where(eq(purchasePostings.invoiceId, inv.id));
    expect(rows.reduce((s, r) => s.plus(r.amount), D(0)).isZero()).toBe(false);
  });

  it("is refused for people who can't approve invoices", async () => {
    await expectAppError(deleteInvoiceUpload(db, storage, lead, invoiceId), "forbidden");
  });

  it("reverses the postings, drops its prices and hides it, keeping the history", async () => {
    const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
    await deleteInvoiceUpload(db, storage, owner, invoiceId);

    const rows = await db.select().from(purchasePostings).where(eq(purchasePostings.invoiceId, invoiceId));
    expect(rows.some((r) => r.kind === "reversal")).toBe(true);
    expect(rows.reduce((s, r) => s.plus(r.amount), D(0)).toFixed(2)).toBe("0.00");
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(inv.status).toBe("deleted");
    expect(inv.identityKey).toBeNull();
    const [after] = await db.select().from(documents).where(eq(documents.id, documentId));
    expect(after.deletedAt).not.toBeNull();
    expect(storage.files.has(doc.storageKey)).toBe(false);
    expect(await db.select().from(priceHistory).where(eq(priceHistory.locationId, owner.locationId))).toHaveLength(0);
    expect((await listInvoices(db, owner)).find((r) => r.id === invoiceId)).toBeUndefined();
    await expectAppError(getInvoiceForReview(db, storage, owner, invoiceId), "not_found");
    await expectAppError(deleteInvoiceUpload(db, storage, owner, invoiceId), "not_found");
  });

  it("lets the same file be uploaded and posted again without being called a duplicate", async () => {
    const again = await uploadInvoiceDocument(db, storage, owner, { bytes, name: "broadline.csv" });
    await runPendingJobs(db, storage);
    const [inv] = await db.select().from(invoices).where(eq(invoices.documentId, again.documentId));
    expect(inv.status).toBe("needs_review");
    expect(inv.duplicateOfId).toBeNull();
  });
});

describe("deleting sales, item sales and labor uploads", () => {
  it("deletes an approved sales report so its sales stop counting, and the file can come back", async () => {
    const bytes = readFileSync("tests/fixtures/synthetic-qu-summary.csv");
    const r = await importSalesFile(db, storage, owner, { bytes, name: "qu.csv" }, { refundsIncludedInNet: true });
    await approveSalesReport(db, owner, r.id, { expectedVersion: r.version });
    expect((await salesTotals(db, owner, r.startDate, r.endDate)).isZero()).toBe(false);
    const [doc] = await db.select().from(documents).where(eq(documents.id, r.documentId!));

    await expectAppError(deleteSalesReport(db, storage, lead, r.id), "forbidden");
    await deleteSalesReport(db, storage, owner, r.id);
    expect(await db.select().from(salesReports).where(eq(salesReports.id, r.id))).toHaveLength(0);
    expect(await db.select().from(salesPeriods).where(eq(salesPeriods.reportId, r.id))).toHaveLength(0);
    expect(await db.select().from(documents).where(eq(documents.id, doc.id))).toHaveLength(0);
    expect(storage.files.has(doc.storageKey)).toBe(false);
    expect((await salesTotals(db, owner, r.startDate, r.endDate)).isZero()).toBe(true);

    const again = await importSalesFile(db, storage, owner, { bytes, name: "qu.csv" }, { refundsIncludedInNet: true });
    expect(again.status).toBe("needs_review");
  });

  it("deletes an approved item sales import", async () => {
    const file = Buffer.from("business_date,item,quantity,net_sales,prepared_voids\n2026-12-07,HAM SANDWICH,10,90.00,0\n");
    const imp = await importItemSalesFile(db, storage, owner, { bytes: file, name: "items.csv" });
    await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });
    await deleteItemSales(db, storage, owner, imp.id);
    expect(await db.select().from(itemSalesImports).where(eq(itemSalesImports.id, imp.id))).toHaveLength(0);
    const again = await importItemSalesFile(db, storage, owner, { bytes: file, name: "items.csv" });
    await approveItemSales(db, owner, again.id, { expectedVersion: again.version }); // no overlap with the deleted one
  });

  it("deletes an approved labor report so its pay stops counting", async () => {
    const bytes = readFileSync("tests/fixtures/synthetic-labor-timecards.csv");
    const r = await importLaborFile(db, storage, owner, { bytes, name: "labor.csv" });
    await approveLaborReport(db, owner, r.id, { expectedVersion: r.version });
    expect((await laborSummary(db, owner)).rows.some((s) => s.id === r.id)).toBe(true);
    await expectAppError(deleteLaborReport(db, storage, lead, r.id), "forbidden");
    await deleteLaborReport(db, storage, owner, r.id);
    expect(await db.select().from(laborReports).where(and(eq(laborReports.id, r.id)))).toHaveLength(0);
    expect((await laborSummary(db, owner)).rows.some((s) => s.id === r.id)).toBe(false);
    const again = await importLaborFile(db, storage, owner, { bytes, name: "labor.csv" });
    expect(again.status).toBe("needs_review");
  });
});
