import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { documents, importJobs, invoiceLines, invoices } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { runPendingJobs } from "@/server/jobs";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import {
  approveAndPostInvoice,
  deleteInvoiceUpload,
  deleteInvoiceUploads,
  findRereadableDocuments,
  getInvoiceForReview,
  rereadInvoiceDocument,
  rereadUntouchedDocuments,
  saveInvoiceReview,
  uploadInvoiceDocument,
} from "@/server/services/invoices";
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

describe("bulk re-read after a new vendor format", () => {
  const later = new Date(Date.now() + 3_600_000);

  it("offers only untouched spreadsheet files read before the format change, and reads them again", async () => {
    const csv2 = Buffer.from("Invoice #,Vendor,Description,Qty,Unit Price,Extended\nB-1,Bulk Produce,TEST ONION,1,2.00,2.00\n");
    const csv3 = Buffer.from("Invoice #,Vendor,Description,Qty,Unit Price,Extended\nB-2,Bulk Produce,TEST CARROT,1,3.00,3.00\n");
    const a = await uploadInvoiceDocument(db, storage, owner, { bytes: csv2, name: "bulk-a.csv" });
    const b = await uploadInvoiceDocument(db, storage, owner, { bytes: csv3, name: "bulk-b.csv" });
    await runPendingJobs(db, storage);

    // Nothing is offered for files read after the newest format.
    const past = new Date(Date.now() - 3_600_000);
    expect((await findRereadableDocuments(db, owner, past)).map((d) => d.documentId)).not.toContain(a.documentId);

    // Edit a draft from file b: it is no longer offered.
    const [bInv] = await fileInvoices(b.documentId);
    const view = await getInvoiceForReview(db, storage, owner, bInv.id);
    await saveInvoiceReview(db, owner, bInv.id, {
      expectedVersion: view.invoice.version,
      vendorId: null,
      newVendorName: "Bulk Produce",
      invoiceNumber: view.invoice.invoiceNumber,
      deliveryDate: null,
      subtotal: null,
      tax: null,
      fees: null,
      discount: null,
      total: "3.00",
      isCreditMemo: false,
      lines: view.lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize, unitPrice: l.unitPrice, lineTotal: l.lineTotal, category: "food" })),
    });
    const offered = (await findRereadableDocuments(db, owner, later)).map((d) => d.documentId);
    expect(offered).toContain(a.documentId);
    expect(offered).not.toContain(b.documentId);

    const queued = await rereadUntouchedDocuments(db, owner, later);
    expect(queued).toBe(offered.length);
    await runPendingJobs(db, storage);
    const [aInv] = await fileInvoices(a.documentId);
    expect(aInv.status).toBe("needs_review");
    expect(aInv.invoiceNumber).toBe("B-1");
    expect((await fileInvoices(b.documentId))[0].id).toBe(bInv.id);
  });
});

describe("deleting a mistaken upload", () => {
  it("removes the file, all its drafts and jobs, and allows uploading it again", async () => {
    const bytes = Buffer.concat([csv, Buffer.from("\n\n")]); // same invoices, a file not uploaded before
    const up = await uploadInvoiceDocument(db, storage, owner, { bytes, name: "mistake.csv" });
    await runPendingJobs(db, storage);
    const drafts = await fileInvoices(up.documentId);
    expect(drafts.length).toBe(3);
    const [doc] = await db.select().from(documents).where(eq(documents.id, up.documentId));
    expect(storage.files.has(doc.storageKey)).toBe(true);

    const res = await deleteInvoiceUpload(db, storage, owner, drafts[1].id);
    expect(res.drafts).toBe(3);
    expect(await fileInvoices(up.documentId)).toHaveLength(0);
    expect(await db.select().from(documents).where(eq(documents.id, up.documentId))).toHaveLength(0);
    expect(await db.select().from(importJobs).where(eq(importJobs.documentId, up.documentId))).toHaveLength(0);
    expect(storage.files.has(doc.storageKey)).toBe(false);

    // The same file can be uploaded again.
    const again = await uploadInvoiceDocument(db, storage, owner, { bytes, name: "mistake.csv" });
    expect(again.documentId).not.toBe(up.documentId);
  });

  it("refuses once an invoice from the file is approved", async () => {
    const all = await db.select().from(invoices).where(eq(invoices.status, "posted"));
    expect(all.length).toBeGreaterThan(0);
    await expect(deleteInvoiceUpload(db, storage, owner, all[0].id)).rejects.toBeInstanceOf(AppError);
  });
});

describe("bulk delete", () => {
  it("deletes each selected file once and skips files that can't be deleted", async () => {
    const one = await uploadInvoiceDocument(db, storage, owner, { bytes: Buffer.concat([csv, Buffer.from("\n\n\n\n")]), name: "batch-1.csv" });
    const two = await uploadInvoiceDocument(db, storage, owner, { bytes: Buffer.from("Invoice #,Vendor,Description,Qty,Unit Price,Extended\nZ-9,Bulk Produce,TEST BEET,1,1.00,1.00\n"), name: "batch-2.csv" });
    await runPendingJobs(db, storage);
    const oneDrafts = await fileInvoices(one.documentId);
    const [twoDraft] = await fileInvoices(two.documentId);
    const [posted] = await db.select().from(invoices).where(eq(invoices.status, "posted"));

    const res = await deleteInvoiceUploads(db, storage, owner, [...oneDrafts.map((d) => d.id), twoDraft.id, posted.id]);
    expect(res.filesDeleted).toBe(2);
    expect(res.invoicesDeleted).toBe(oneDrafts.length + 1);
    expect(res.skipped).toHaveLength(1);
    expect(await fileInvoices(one.documentId)).toHaveLength(0);
    expect(await fileInvoices(two.documentId)).toHaveLength(0);
    expect((await db.select().from(invoices).where(eq(invoices.id, posted.id)))[0].status).toBe("posted");
  });
});

describe("remembered categories", () => {
  it("fills categories on a vendor's other drafts from what was approved before", async () => {
    const head = "Invoice #,Vendor,Delivery Date,SKU,Description,Qty,Unit Price,Extended,Invoice Total\n";
    const a = Buffer.from(head + "C-1,Category Test Foods,12/01/2026,7001,TEST FLOUR,1,10.00,10.00,15.00\nC-1,Category Test Foods,12/01/2026,,TEST NAPKINS,1,5.00,5.00,15.00\n");
    const b = Buffer.from(head + "C-2,Category Test Foods,12/08/2026,7001,TEST FLOUR,2,10.00,20.00,29.00\nC-2,Category Test Foods,12/08/2026,,test napkins ,1,5.00,5.00,29.00\nC-2,Category Test Foods,12/08/2026,7002,TEST NEW ITEM,1,4.00,4.00,29.00\n");
    const upA = await uploadInvoiceDocument(db, storage, owner, { bytes: a, name: "cat-a.csv" });
    const upB = await uploadInvoiceDocument(db, storage, owner, { bytes: b, name: "cat-b.csv" });
    await runPendingJobs(db, storage);
    const [invA] = await fileInvoices(upA.documentId);
    const [invB] = await fileInvoices(upB.documentId);

    const view = await getInvoiceForReview(db, storage, owner, invA.id);
    const saved = await saveInvoiceReview(db, owner, invA.id, {
      expectedVersion: view.invoice.version,
      vendorId: null,
      newVendorName: "Category Test Foods",
      invoiceNumber: view.invoice.invoiceNumber,
      deliveryDate: view.invoice.deliveryDate,
      subtotal: null,
      tax: null,
      fees: null,
      discount: null,
      total: view.invoice.total,
      isCreditMemo: false,
      lines: view.lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize, unitPrice: l.unitPrice, lineTotal: l.lineTotal, category: l.sku ? "food" : "packaging" })),
    });
    await approveAndPostInvoice(db, owner, invA.id, { expectedVersion: saved.version });

    const linesB = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invB.id));
    const cat = (d: string) => linesB.find((l) => l.description?.trim().toLowerCase() === d)!.category;
    expect(cat("test flour")).toBe("food"); // same SKU
    expect(cat("test napkins")).toBe("packaging"); // no SKU, same description
    expect(cat("test new item")).toBeNull(); // never seen: left for the reviewer

    // A later upload from the same vendor is filled as soon as it is read.
    const c = Buffer.from(head + "C-3,Category Test Foods,12/15/2026,7001,TEST FLOUR,1,10.00,10.00,10.00\n");
    const upC = await uploadInvoiceDocument(db, storage, owner, { bytes: c, name: "cat-c.csv" });
    await runPendingJobs(db, storage);
    const [invC] = await fileInvoices(upC.documentId);
    const [lineC] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invC.id));
    expect(lineC.category).toBe("food");
  });
});

describe("linking POS names in bulk", () => {
  it("creates menu items named like the POS, reuses existing ones, and marks names not food", async () => {
    const { createMenuItemsForPosNames, ignorePosNames, resolvePosNames, createMenuItem } = await import("@/server/services/recipes");
    await createMenuItem(db, owner, { name: "Test Bulk Sourdough" });
    const r = await createMenuItemsForPosNames(db, owner, ["Test Bulk Sourdough", "Test  Bulk Soda", "test bulk soda"]);
    expect(r).toEqual({ linked: 2, created: 1 });
    await ignorePosNames(db, owner, ["No Test Mayo"]);
    const names = await resolvePosNames(db, owner);
    expect(names.get("test bulk sourdough")?.menuItemId).toBeTruthy();
    expect(names.get("test bulk soda")?.menuItemId).toBeTruthy();
    expect(names.get("no test mayo")?.ignored).toBe(true);
  });
});
