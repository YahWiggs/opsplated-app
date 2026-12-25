import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/db/client";
import {
  documents,
  importJobs,
  invoiceLines,
  invoices,
  locations,
  priceHistory,
  purchasePostings,
  vendorProducts,
  vendors,
} from "@/db/schema";
import { SPEND_CATEGORIES, SpendCategory } from "@/domain/costEngine";
import { checkUpload, safeFileName } from "@/domain/files";
import { allocateProportionally } from "@/domain/invoices/allocation";
import { documentHash, findDuplicate, invoiceIdentityKey } from "@/domain/invoices/duplicates";
import { DraftHeader, DraftLine, reconcileInvoice } from "@/domain/invoices/reconcile";
import { TEMPLATES_UPDATED_AT } from "@/domain/invoices/tabularExtractor";
import { assertTransition, ExtractedInvoice, InvoiceStatus } from "@/domain/invoices/types";
import { D, parseAmount, ZERO } from "@/domain/money";
import { matchStandardVendor, normalizeVendorName } from "@/domain/vendors";
import { audit, can, LocationContext, requireAnyPermission, requirePermission } from "../access";
import { AppError } from "../errors";
import { postInvoiceReceipts, reverseMovements } from "./inventory";
import { ensureStandardVendors } from "./vendors";
import type { Storage } from "../storage";

export { normalizeVendorName };
export { ensureStandardVendors };

/**
 * Find the vendor a receipt name belongs to: an exact (normalized) name first, then a standard
 * vendor whose pattern matches, so "SAM'S CLUB #6372" lands on Sam's Club.
 */
async function findVendorByName(db: DbOrTx, organizationId: string, rawName: string) {
  const [exact] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.organizationId, organizationId), eq(vendors.normalizedName, normalizeVendorName(rawName))));
  if (exact) return exact.id;
  const std = matchStandardVendor(rawName);
  if (!std) return null;
  await ensureStandardVendors(db, organizationId);
  const [v] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.organizationId, organizationId), eq(vendors.normalizedName, normalizeVendorName(std.name)), isNull(vendors.deletedAt)));
  return v?.id ?? null;
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export async function uploadInvoiceDocument(
  db: Db,
  storage: Storage,
  ctx: LocationContext,
  file: { bytes: Uint8Array; name: string },
) {
  requirePermission(ctx, "invoice:upload");
  const check = checkUpload(file.bytes, file.name, ["pdf", "csv", "xlsx", "jpeg", "png"]);
  if (!check.ok) throw new AppError("unsupported_file", check.reason);

  const sha256 = documentHash(file.bytes);
  const [existing] = await db
    .select({ id: documents.id, invoiceId: invoices.id })
    .from(documents)
    .leftJoin(invoices, eq(invoices.documentId, documents.id))
    .where(and(eq(documents.locationId, ctx.locationId), eq(documents.kind, "invoice"), eq(documents.sha256, sha256), isNull(documents.deletedAt)));
  if (existing) {
    throw new AppError("duplicate", "This exact file was already uploaded for this location.", { invoiceId: existing.invoiceId });
  }

  const ext = check.type === "jpeg" ? "jpg" : check.type;
  const storageKey = `org/${ctx.organizationId}/loc/${ctx.locationId}/invoices/${randomUUID()}.${ext}`;
  await storage.put(storageKey, file.bytes, check.mime);

  try {
    return await db.transaction(async (tx) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          kind: "invoice",
          storageKey,
          sha256,
          mime: check.mime,
          sizeBytes: file.bytes.length,
          originalName: safeFileName(file.name),
          uploadedBy: ctx.userId,
        })
        .returning();
      const [inv] = await tx
        .insert(invoices)
        .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, documentId: doc.id, status: "uploaded" })
        .returning();
      await tx.insert(importJobs).values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        documentId: doc.id,
        type: "extract_invoice",
      });
      await audit(tx, ctx, "invoice.uploaded", "invoice", inv.id, { file: doc.originalName, sha256 });
      return inv;
    });
  } catch (e) {
    // Unique (location, kind, hash) lost a race with a concurrent upload of the same file.
    if (e instanceof Error && "code" in e && (e as { code?: string }).code === "23505") {
      throw new AppError("duplicate", "This exact file was already uploaded for this location.");
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Extraction result → draft (called by the job worker)
// ---------------------------------------------------------------------------

export async function applyExtraction(db: Db, invoiceId: string, extraction: ExtractedInvoice) {
  await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.status !== "extracting") return; // already handled (idempotent retry)

    let vendorId: string | null = null;
    if (extraction.vendorName.value) {
      vendorId = await findVendorByName(tx, inv.organizationId, extraction.vendorName.value);
    }

    // Look up saved SKU mappings to pre-fill categories.
    const skus = extraction.lines.map((l) => l.sku.value).filter((s): s is string => !!s);
    const mapped = vendorId && skus.length
      ? await tx.select().from(vendorProducts).where(and(eq(vendorProducts.vendorId, vendorId), inArray(vendorProducts.sku, skus)))
      : [];
    const bySku = new Map(mapped.map((m) => [m.sku, m]));

    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    if (extraction.lines.length) {
      await tx.insert(invoiceLines).values(
        extraction.lines.map((l) => {
          const known = l.sku.value ? bySku.get(l.sku.value) : undefined;
          const qty = l.quantityReceived.value ?? l.quantityOrdered.value;
          const confidence = Math.min(l.sku.confidence || 1, l.quantityReceived.confidence || l.quantityOrdered.confidence, l.unitPrice.confidence, l.lineTotal.confidence);
          return {
            organizationId: inv.organizationId,
            locationId: inv.locationId,
            invoiceId: inv.id,
            lineNumber: l.lineNumber,
            sku: l.sku.value,
            description: l.description.value,
            quantity: qty,
            unit: l.unit.value,
            packSize: l.packSize.value,
            unitPrice: l.unitPrice.value,
            lineTotal: l.lineTotal.value,
            catchWeight: l.catchWeight?.value ?? null,
            category: known?.category ?? null,
            vendorProductId: known?.id ?? null,
            raw: l,
            confidence: confidence.toFixed(3),
          };
        }),
      );
    }

    const identityKey =
      vendorId && extraction.invoiceNumber.value
        ? invoiceIdentityKey({ organizationId: inv.organizationId, locationId: inv.locationId, vendorId, invoiceNumber: extraction.invoiceNumber.value })
        : null;
    const dup = identityKey ? await findIdentityDuplicate(tx, inv.locationId, identityKey, inv.id) : null;
    const status: InvoiceStatus = dup ? "duplicate" : "needs_review";
    assertTransition("extracting", status);

    await tx
      .update(invoices)
      .set({
        vendorId,
        vendorNameRaw: extraction.vendorName.value,
        invoiceNumber: extraction.invoiceNumber.value,
        identityKey,
        deliveryDate: extraction.deliveryDate.value,
        subtotal: extraction.subtotal.value,
        tax: extraction.tax.value,
        fees: extraction.fees.value,
        discount: extraction.discount.value,
        total: extraction.total.value,
        isCreditMemo: extraction.isCreditMemo,
        extraction,
        extractionError: null,
        duplicateOfId: dup,
        status,
        version: sql`${invoices.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, inv.id));
    if (vendorId) await fillKnownCategories(tx, inv.organizationId, vendorId, [inv.id]);
  });
}

async function findIdentityDuplicate(db: DbOrTx, locationId: string, identityKey: string, excludeId: string) {
  const rows = await db
    .select({ id: invoices.id, status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.locationId, locationId), eq(invoices.identityKey, identityKey), ne(invoices.id, excludeId), ne(invoices.status, "deleted")));
  const hit = findDuplicate(
    { documentHash: "", identityKey },
    rows.filter((r) => r.status !== "duplicate").map((r) => ({ id: r.id, identityKey, documentHash: `-${r.id}`, status: r.status })),
  );
  return hit.duplicateOf;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function loadInvoice(db: DbOrTx, ctx: LocationContext, invoiceId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) throw new AppError("not_found", "Invoice not found.");
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId), ne(invoices.status, "deleted")));
  if (!inv) throw new AppError("not_found", "Invoice not found.");
  return inv;
}

export async function listInvoices(db: DbOrTx, ctx: LocationContext, opts: { status?: InvoiceStatus[]; limit?: number; offset?: number } = {}) {
  requireAnyPermission(ctx, "invoice:upload", "invoice:review", "invoice:approve");
  const where = [eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId), ne(invoices.status, "deleted")];
  if (opts.status?.length) where.push(inArray(invoices.status, opts.status));
  return db
    .select({
      id: invoices.id,
      status: invoices.status,
      vendorName: sql<string | null>`coalesce(${vendors.name}, ${invoices.vendorNameRaw})`,
      invoiceNumber: invoices.invoiceNumber,
      deliveryDate: invoices.deliveryDate,
      total: invoices.total,
      isCreditMemo: invoices.isCreditMemo,
      createdAt: invoices.createdAt,
      fileName: documents.originalName,
      uploadedBy: documents.uploadedBy,
      documentId: invoices.documentId,
      fileInvoiceCount: sql<number>`(select count(*)::int from ${invoices} f where f.document_id = ${documents.id} and f.status <> 'deleted')`,
    })
    .from(invoices)
    .innerJoin(documents, eq(documents.id, invoices.documentId))
    .leftJoin(vendors, eq(vendors.id, invoices.vendorId))
    .where(and(...where))
    .orderBy(desc(invoices.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200))
    .offset(opts.offset ?? 0);
}

export async function getInvoiceForReview(db: DbOrTx, storage: Storage, ctx: LocationContext, invoiceId: string) {
  requireAnyPermission(ctx, "invoice:upload", "invoice:review", "invoice:approve");
  const inv = await loadInvoice(db, ctx, invoiceId);
  const lines = await db
    .select()
    .from(invoiceLines)
    .where(and(eq(invoiceLines.invoiceId, inv.id), eq(invoiceLines.removed, false)))
    .orderBy(asc(invoiceLines.lineNumber));
  const [doc] = await db.select().from(documents).where(eq(documents.id, inv.documentId));
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const [{ fromSameFile }] = await db
    .select({ fromSameFile: sql<number>`count(*)::int` })
    .from(invoices)
    .where(and(eq(invoices.documentId, inv.documentId), eq(invoices.locationId, ctx.locationId), ne(invoices.status, "deleted")));
  await ensureStandardVendors(db, ctx.organizationId);
  const vendorList = await db
    .select({ id: vendors.id, name: vendors.name })
    .from(vendors)
    .where(and(eq(vendors.organizationId, ctx.organizationId), sql`${vendors.deletedAt} is null`))
    .orderBy(asc(vendors.name));

  const known = inv.vendorId
    ? await db.select().from(vendorProducts).where(eq(vendorProducts.vendorId, inv.vendorId))
    : [];
  const reconciliation = reconcileInvoice(toDraftHeader(inv), lines.map(toDraftLine), {
    tolerance: loc.reconcileTolerance,
    knownSkus: inv.vendorId ? new Map(known.map((k) => [k.sku, { unit: k.purchaseUnit }])) : undefined,
  });
  return {
    invoice: inv,
    lines,
    vendors: vendorList,
    document: { name: doc.originalName, uploadedBy: doc.uploadedBy, mime: doc.mime, storageKey: doc.storageKey, url: await storage.signedUrl(doc.storageKey, 600), invoiceCount: fromSameFile },
    reconciliation: {
      ...reconciliation,
      computedSubtotal: reconciliation.computedSubtotal.toFixed(2),
      computedTotal: reconciliation.computedTotal?.toFixed(2) ?? null,
    },
  };
}

function toDraftHeader(inv: typeof invoices.$inferSelect): DraftHeader {
  return {
    vendorId: inv.vendorId,
    invoiceNumber: inv.invoiceNumber,
    deliveryDate: inv.deliveryDate,
    subtotal: inv.subtotal,
    tax: inv.tax,
    fees: inv.fees,
    discount: inv.discount,
    total: inv.total,
  };
}

function toDraftLine(l: typeof invoiceLines.$inferSelect): DraftLine {
  return {
    lineNumber: l.lineNumber,
    sku: l.sku,
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    lineTotal: l.lineTotal,
    catchWeight: l.catchWeight,
    confidence: l.confidence === null ? undefined : Number(l.confidence),
  };
}

// ---------------------------------------------------------------------------
// Review edits
// ---------------------------------------------------------------------------

export interface ReviewInput {
  expectedVersion: number;
  vendorId?: string | null;
  newVendorName?: string | null;
  invoiceNumber: string | null;
  deliveryDate: string | null;
  subtotal: string | null;
  tax: string | null;
  fees: string | null;
  discount: string | null;
  total: string | null;
  isCreditMemo: boolean;
  goodsReturned?: boolean | null;
  lines: {
    lineNumber: number;
    sku: string | null;
    description: string | null;
    quantity: string | null;
    unit: string | null;
    packSize: string | null;
    unitPrice: string | null;
    lineTotal: string | null;
    category: SpendCategory | null;
  }[];
}

function cleanAmount(v: string | null, field: string): string | null {
  if (v === null || v.trim() === "") return null;
  const d = parseAmount(v);
  if (d === null) throw new AppError("bad_request", `${field} must be a number.`);
  return d.toString();
}

function cleanDate(v: string | null): string | null {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new AppError("bad_request", "Delivery date must be YYYY-MM-DD.");
  return v;
}

export async function saveInvoiceReview(db: Db, ctx: LocationContext, invoiceId: string, input: ReviewInput) {
  requirePermission(ctx, "invoice:review");
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId)))
      .for("update");
    if (!inv) throw new AppError("not_found", "Invoice not found.");
    if (inv.status !== "needs_review" && inv.status !== "duplicate") {
      throw new AppError("invalid_state", `This invoice is ${inv.status.replace("_", " ")} and cannot be edited.`);
    }
    if (inv.version !== input.expectedVersion) {
      throw new AppError("conflict", "Someone else changed this invoice. Reload to see their changes.");
    }

    let vendorId = input.vendorId ?? null;
    if (!vendorId && input.newVendorName?.trim()) {
      const typed = input.newVendorName.trim();
      // Typing "Sams club" picks the standard Sam's Club instead of making a near-duplicate.
      const name = matchStandardVendor(typed)?.name ?? typed;
      const normalized = normalizeVendorName(name);
      await tx
        .insert(vendors)
        .values({ organizationId: ctx.organizationId, name, normalizedName: normalized })
        .onConflictDoNothing();
      const [v] = await tx
        .select({ id: vendors.id })
        .from(vendors)
        .where(and(eq(vendors.organizationId, ctx.organizationId), eq(vendors.normalizedName, normalized)));
      vendorId = v.id;
      await audit(tx, ctx, "vendor.created", "vendor", v.id, { name });
    } else if (vendorId) {
      const [v] = await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.id, vendorId), eq(vendors.organizationId, ctx.organizationId)));
      if (!v) throw new AppError("bad_request", "Unknown vendor.");
    }

    const invoiceNumber = input.invoiceNumber?.trim() || null;
    const identityKey =
      vendorId && invoiceNumber
        ? invoiceIdentityKey({ organizationId: ctx.organizationId, locationId: ctx.locationId, vendorId, invoiceNumber })
        : null;
    const dup = identityKey ? await findIdentityDuplicate(tx, ctx.locationId, identityKey, inv.id) : null;
    const status: InvoiceStatus = dup && !inv.duplicateOverrideBy ? "duplicate" : "needs_review";

    // Upsert lines by number; flag lines that disappeared instead of deleting them.
    const existing = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    const byNumber = new Map(existing.map((l) => [l.lineNumber, l]));
    const seen = new Set<number>();
    for (const l of input.lines) {
      if (!Number.isInteger(l.lineNumber) || l.lineNumber < 1) throw new AppError("bad_request", "Invalid line number.");
      if (seen.has(l.lineNumber)) throw new AppError("bad_request", `Line ${l.lineNumber} appears twice.`);
      seen.add(l.lineNumber);
      if (l.category && !SPEND_CATEGORIES.includes(l.category)) throw new AppError("bad_request", "Invalid category.");
      const values = {
        sku: l.sku?.trim() || null,
        description: l.description?.trim() || null,
        quantity: cleanAmount(l.quantity, `Line ${l.lineNumber} quantity`),
        unit: l.unit?.trim() || null,
        packSize: l.packSize?.trim() || null,
        unitPrice: cleanAmount(l.unitPrice, `Line ${l.lineNumber} unit price`),
        lineTotal: cleanAmount(l.lineTotal, `Line ${l.lineNumber} total`),
        category: l.category,
        removed: false,
        updatedAt: new Date(),
      };
      const prev = byNumber.get(l.lineNumber);
      if (prev) await tx.update(invoiceLines).set(values).where(eq(invoiceLines.id, prev.id));
      else
        await tx.insert(invoiceLines).values({
          ...values,
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          invoiceId: inv.id,
          lineNumber: l.lineNumber,
          raw: { manual: true },
        });
    }
    for (const prev of existing) {
      if (!seen.has(prev.lineNumber) && !prev.removed) {
        await tx.update(invoiceLines).set({ removed: true, updatedAt: new Date() }).where(eq(invoiceLines.id, prev.id));
      }
    }

    const [updated] = await tx
      .update(invoices)
      .set({
        vendorId,
        invoiceNumber,
        identityKey,
        deliveryDate: cleanDate(input.deliveryDate),
        subtotal: cleanAmount(input.subtotal, "Subtotal"),
        tax: cleanAmount(input.tax, "Tax"),
        fees: cleanAmount(input.fees, "Fees"),
        discount: cleanAmount(input.discount, "Discount"),
        total: cleanAmount(input.total, "Total"),
        isCreditMemo: input.isCreditMemo,
        goodsReturned: input.isCreditMemo ? input.goodsReturned ?? null : null,
        duplicateOfId: dup,
        status,
        version: inv.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, inv.id))
      .returning();
    await audit(tx, ctx, "invoice.edited", "invoice", inv.id, { version: updated.version });
    if (vendorId) {
      await fillKnownCategories(tx, ctx.organizationId, vendorId, [inv.id]);
      await linkMatchingDrafts(tx, ctx, vendorId, inv.vendorNameRaw, inv.id);
    }
    return updated;
  });
}

/**
 * Once a reviewer settles which vendor an extracted name means, other drafts at the same
 * location that were read with that same name (and have no vendor yet) get linked too, so a
 * 30-invoice export only needs the vendor chosen once. Only exact name matches (after
 * normalization) are linked; anything else is left for the reviewer.
 */
async function linkMatchingDrafts(tx: DbOrTx, ctx: LocationContext, vendorId: string, rawName: string | null, exceptId: string) {
  const [vendor] = await tx.select({ normalizedName: vendors.normalizedName }).from(vendors).where(eq(vendors.id, vendorId));
  const names = new Set([vendor?.normalizedName, rawName ? normalizeVendorName(rawName) : null].filter((n): n is string => !!n));
  if (!names.size) return;
  const candidates = await tx
    .select({ id: invoices.id, vendorNameRaw: invoices.vendorNameRaw, invoiceNumber: invoices.invoiceNumber, duplicateOverrideBy: invoices.duplicateOverrideBy })
    .from(invoices)
    .where(
      and(
        eq(invoices.organizationId, ctx.organizationId),
        eq(invoices.locationId, ctx.locationId),
        eq(invoices.status, "needs_review"),
        sql`${invoices.vendorId} is null`,
        sql`${invoices.vendorNameRaw} is not null`,
        ne(invoices.id, exceptId),
      ),
    );
  const matches = candidates.filter((c) => names.has(normalizeVendorName(c.vendorNameRaw!)));
  for (const c of matches) {
    // Same identity and duplicate rules as a manual save, so linking can't hide a duplicate.
    const identityKey = c.invoiceNumber
      ? invoiceIdentityKey({ organizationId: ctx.organizationId, locationId: ctx.locationId, vendorId, invoiceNumber: c.invoiceNumber })
      : null;
    const dup = identityKey ? await findIdentityDuplicate(tx, ctx.locationId, identityKey, c.id) : null;
    await tx
      .update(invoices)
      .set({
        vendorId,
        identityKey,
        duplicateOfId: dup,
        status: dup && !c.duplicateOverrideBy ? "duplicate" : "needs_review",
        version: sql`${invoices.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.id, c.id), eq(invoices.status, "needs_review"), sql`${invoices.vendorId} is null`));
  }
  if (matches.length) {
    await fillKnownCategories(tx, ctx.organizationId, vendorId, matches.map((m) => m.id));
    await audit(tx, ctx, "invoice.vendor_linked", "vendor", vendorId, { invoices: matches.length });
  }
}

// ---------------------------------------------------------------------------
// Approve + post
// ---------------------------------------------------------------------------

export async function approveAndPostInvoice(
  db: Db,
  ctx: LocationContext,
  invoiceId: string,
  opts: { expectedVersion: number; duplicateOverrideReason?: string },
) {
  requirePermission(ctx, "invoice:approve");
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId)))
      .for("update");
    if (!inv) throw new AppError("not_found", "Invoice not found.");
    if (inv.status === "posted") return inv; // idempotent
    if (inv.version !== opts.expectedVersion) throw new AppError("conflict", "This invoice changed since you opened it. Reload and review again.");

    let overrideBy: string | null = inv.duplicateOverrideBy;
    if (inv.status === "duplicate") {
      requirePermission(ctx, "invoice:duplicate_override");
      const reason = opts.duplicateOverrideReason?.trim();
      if (!reason || reason.length < 5) {
        throw new AppError("duplicate", "This looks like an invoice that was already entered. Give a reason to approve it anyway.", {
          duplicateOfId: inv.duplicateOfId,
        });
      }
      overrideBy = ctx.userId;
      await tx.update(invoices).set({ duplicateOverrideBy: ctx.userId, duplicateOverrideReason: reason }).where(eq(invoices.id, inv.id));
      await audit(tx, ctx, "invoice.duplicate_override", "invoice", inv.id, { reason, duplicateOfId: inv.duplicateOfId });
    } else if (inv.status !== "needs_review") {
      throw new AppError("invalid_state", `This invoice is ${inv.status.replace("_", " ")} and cannot be approved.`);
    }

    const lines = await tx
      .select()
      .from(invoiceLines)
      .where(and(eq(invoiceLines.invoiceId, inv.id), eq(invoiceLines.removed, false)))
      .orderBy(asc(invoiceLines.lineNumber));
    const [loc] = await tx.select().from(locations).where(eq(locations.id, ctx.locationId));

    const rec = reconcileInvoice(toDraftHeader(inv), lines.map(toDraftLine), { tolerance: loc.reconcileTolerance });
    const errors = rec.issues.filter((i) => i.severity === "error");
    if (errors.length) {
      throw new AppError("invalid_state", "Fix the highlighted problems before approving.", { issues: errors });
    }
    if (lines.length === 0) throw new AppError("invalid_state", "An invoice needs at least one line.");
    const uncategorized = lines.filter((l) => !l.category).map((l) => l.lineNumber);
    if (uncategorized.length) {
      throw new AppError("invalid_state", `Choose a category for line ${uncategorized.join(", ")}.`, { lines: uncategorized });
    }
    if (!inv.vendorId || !inv.deliveryDate) throw new AppError("invalid_state", "Vendor and delivery date are required.");

    // Save SKU mappings for next time.
    for (const l of lines) {
      if (!l.sku) continue;
      const [vp] = await tx
        .insert(vendorProducts)
        .values({
          organizationId: ctx.organizationId,
          vendorId: inv.vendorId,
          sku: l.sku,
          description: l.description,
          category: l.category!,
          purchaseUnit: l.unit,
        })
        .onConflictDoUpdate({
          target: [vendorProducts.vendorId, vendorProducts.sku],
          set: { description: l.description, category: l.category!, purchaseUnit: l.unit, updatedAt: new Date() },
        })
        .returning();
      await tx.update(invoiceLines).set({ vendorProductId: vp.id }).where(eq(invoiceLines.id, l.id));
      if (l.unitPrice !== null && !D(l.lineTotal ?? 0).isNeg()) {
        await tx
          .insert(priceHistory)
          .values({
            organizationId: ctx.organizationId,
            locationId: ctx.locationId,
            vendorProductId: vp.id,
            invoiceLineId: l.id,
            effectiveDate: inv.deliveryDate,
            unitPrice: l.unitPrice,
            unit: l.unit,
          })
          .onConflictDoUpdate({
            target: priceHistory.invoiceLineId,
            set: { unitPrice: l.unitPrice, unit: l.unit, effectiveDate: inv.deliveryDate, vendorProductId: vp.id },
          });
      }
    }

    // Purchase ledger. Source keys include the invoice version, so a reopened
    // and re-approved invoice posts fresh rows while a retry posts nothing new.
    const base = { organizationId: ctx.organizationId, locationId: ctx.locationId, invoiceId: inv.id, vendorId: inv.vendorId, businessDate: inv.deliveryDate, postedBy: ctx.userId };
    const rows: (typeof purchasePostings.$inferInsert)[] = [];
    const weights: Partial<Record<SpendCategory, string>> = {};
    for (const l of lines) {
      const amount = D(l.lineTotal!);
      const signed = inv.isCreditMemo && amount.gt(0) ? amount.negated() : amount;
      rows.push({ ...base, invoiceLineId: l.id, category: l.category!, kind: signed.isNeg() ? "credit" : "purchase", amount: signed.toString(), sourceKey: `invoice:${inv.id}:v${inv.version}:line:${l.lineNumber}` });
      weights[l.category!] = D(weights[l.category!] ?? 0).plus(signed.abs()).toString();
    }
    const sign = inv.isCreditMemo ? -1 : 1;
    const extras: [string, string | null, number][] = [
      ["tax", inv.tax, sign],
      ["fees", inv.fees, sign],
      ["discount", inv.discount, -sign],
    ];
    for (const [name, value, s] of extras) {
      const amt = parseAmount(value);
      if (!amt || amt.isZero()) continue;
      const signed = amt.abs().times(s);
      const parts =
        loc.feeAllocation === "proportional" || name === "discount"
          ? allocateProportionally(signed, weights)
          : { other: signed };
      for (const [cat, part] of Object.entries(parts) as [SpendCategory, ReturnType<typeof D>][]) {
        if (part.isZero()) continue;
        rows.push({ ...base, category: cat, kind: "allocation", amount: part.toString(), sourceKey: `invoice:${inv.id}:v${inv.version}:${name}:${cat}` });
      }
    }
    if (rows.length) await tx.insert(purchasePostings).values(rows).onConflictDoNothing({ target: purchasePostings.sourceKey });

    const [posted] = await tx
      .update(invoices)
      .set({ status: "posted", approvedBy: ctx.userId, approvedAt: new Date(), postedAt: new Date(), duplicateOverrideBy: overrideBy, updatedAt: new Date() })
      .where(eq(invoices.id, inv.id))
      .returning();
    const postedTotal = rows.reduce((s, r) => s.plus(r.amount), ZERO);
    const stock = await postInvoiceReceipts(tx, ctx, inv.id);
    await audit(tx, ctx, "invoice.posted", "invoice", inv.id, {
      version: inv.version,
      postedTotal: postedTotal.toFixed(2),
      rows: rows.length,
      stockMovements: stock.posted,
      stockProblems: stock.problems,
    });
    // Categories chosen here now fill the same products on this vendor's other open drafts.
    await fillKnownCategories(tx, ctx.organizationId, inv.vendorId);
    return posted;
  });
}

/** Reopen a posted invoice for correction: posts reversing entries and returns it to review. */
export async function reopenInvoice(db: Db, ctx: LocationContext, invoiceId: string, reason: string) {
  requirePermission(ctx, "invoice:approve");
  if (!reason?.trim()) throw new AppError("bad_request", "Give a reason for reopening this invoice.");
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId)))
      .for("update");
    if (!inv || inv.status === "deleted") throw new AppError("not_found", "Invoice not found.");
    assertTransition(inv.status as InvoiceStatus, "needs_review");
    const prefix = `invoice:${inv.id}:v${inv.version}:`;
    const live = await tx
      .select()
      .from(purchasePostings)
      .where(and(eq(purchasePostings.invoiceId, inv.id), sql`${purchasePostings.sourceKey} like ${prefix + "%"}`));
    if (live.length) {
      await tx
        .insert(purchasePostings)
        .values(
          live.map((p) => ({
            organizationId: p.organizationId,
            locationId: p.locationId,
            invoiceId: p.invoiceId,
            invoiceLineId: p.invoiceLineId,
            vendorId: p.vendorId,
            businessDate: p.businessDate,
            category: p.category,
            kind: "reversal" as const,
            amount: D(p.amount).negated().toString(),
            sourceKey: `reversal:${p.id}`,
            reversalOfId: p.id,
            postedBy: ctx.userId,
          })),
        )
        .onConflictDoNothing({ target: purchasePostings.sourceKey });
    }
    const stockReversed = await reverseMovements(tx, ctx, { prefix: `invoice:${inv.id}:` });
    const [updated] = await tx
      .update(invoices)
      .set({ status: "needs_review", version: inv.version + 1, approvedAt: null, approvedBy: null, postedAt: null, updatedAt: new Date() })
      .where(eq(invoices.id, inv.id))
      .returning();
    await audit(tx, ctx, "invoice.reopened", "invoice", inv.id, { reason, reversed: live.length, stockReversed });
    return updated;
  });
}

// ---------------------------------------------------------------------------
// Read a file again
// ---------------------------------------------------------------------------

/** Invoice statuses that have touched the ledgers; their file can't be re-read until they are reopened. */
const LOCKED_STATUSES: InvoiceStatus[] = ["approved", "posted"];

/** Whether the delete-upload control should be offered for this invoice (the server re-checks everything). */
export function canOfferUploadDelete(ctx: LocationContext, status: InvoiceStatus, uploadedBy: string) {
  if (status === "extracting" || status === "deleted") return false;
  // Approved invoices are on the books: deleting one posts reversals, so it takes an approver.
  if (LOCKED_STATUSES.includes(status)) return can(ctx, "invoice:approve");
  return can(ctx, "invoice:review") || (can(ctx, "invoice:upload") && uploadedBy === ctx.userId);
}

/**
 * Throw away the drafts made from an uploaded file and read the file again,
 * e.g. after the reader learned a new vendor format. Only allowed while no
 * invoice from the file has been approved, so nothing has been posted.
 * Edits made to those drafts are lost; the caller confirms that first.
 */
export async function rereadInvoiceDocument(db: Db, ctx: LocationContext, invoiceId: string) {
  requirePermission(ctx, "invoice:review");
  return db.transaction(async (tx) => {
    const inv = await loadInvoice(tx, ctx, invoiceId);
    const drafts = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.documentId, inv.documentId), eq(invoices.locationId, ctx.locationId)))
      .orderBy(asc(invoices.createdAt), asc(invoices.id))
      .for("update");
    if (drafts.some((d) => LOCKED_STATUSES.includes(d.status))) {
      throw new AppError("invalid_state", "Some invoices from this file are already approved. Reopen them before reading the file again.");
    }
    if (drafts.some((d) => d.status === "uploaded" || d.status === "extracting")) {
      throw new AppError("invalid_state", "This file is being read right now. Refresh in a few seconds.");
    }
    const [keep, ...rest] = drafts;
    if (rest.length) await tx.delete(invoices).where(inArray(invoices.id, rest.map((d) => d.id)));
    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, keep.id));
    await tx
      .update(invoices)
      .set({
        status: "uploaded",
        vendorId: null,
        vendorNameRaw: null,
        invoiceNumber: null,
        identityKey: null,
        deliveryDate: null,
        subtotal: null,
        tax: null,
        fees: null,
        discount: null,
        total: null,
        isCreditMemo: false,
        goodsReturned: null,
        duplicateOfId: null,
        duplicateOverrideBy: null,
        duplicateOverrideReason: null,
        extraction: null,
        extractionError: null,
        version: keep.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, keep.id));
    await tx.insert(importJobs).values({ organizationId: ctx.organizationId, locationId: ctx.locationId, documentId: inv.documentId, type: "extract_invoice" });
    await audit(tx, ctx, "invoice.reread", "document", inv.documentId, { discardedDrafts: drafts.length });
    return { invoiceId: keep.id, discarded: drafts.length };
  });
}

/** Most files one "read again" click will queue. */
export const MAX_BULK_REREAD = 200;

/**
 * Spreadsheet uploads at this location that were last read before the reader learned
 * its newest vendor formats, whose drafts nobody has changed since, and none of which
 * are approved or still being read. These can be read again without losing anyone's work.
 */
export async function findRereadableDocuments(
  db: DbOrTx,
  ctx: LocationContext,
  readBefore: Date = TEMPLATES_UPDATED_AT,
): Promise<{ documentId: string; invoiceId: string }[]> {
  const res = await db.execute<{ document_id: string; invoice_id: string }>(sql`
    select d.id as document_id,
           (select i.id from ${invoices} i where i.document_id = d.id order by i.created_at, i.id limit 1) as invoice_id
    from ${documents} d
    where d.organization_id = ${ctx.organizationId}
      and d.location_id = ${ctx.locationId}
      and d.kind = 'invoice'
      and (d.mime = 'text/csv' or d.mime like '%spreadsheetml%')
      and exists (select 1 from ${invoices} i where i.document_id = d.id)
      and coalesce((select max(j.created_at) from ${importJobs} j where j.document_id = d.id), d.created_at) < ${readBefore.toISOString()}
      and not exists (
        select 1 from ${invoices} i
        where i.document_id = d.id and i.status not in ('needs_review', 'duplicate', 'failed')
      )
      and not exists (
        select 1 from ${invoices} i
        join audit_events a on a.entity_type = 'invoice' and a.entity_id = i.id::text and a.action = 'invoice.edited'
        where i.document_id = d.id
          and a.created_at >= coalesce((select max(j.created_at) from ${importJobs} j where j.document_id = d.id), d.created_at)
      )
    order by d.created_at
    limit ${MAX_BULK_REREAD}
  `);
  return res.rows.map((r) => ({ documentId: r.document_id, invoiceId: r.invoice_id }));
}

/** Read every untouched spreadsheet upload again. Returns how many files were queued. */
export async function rereadUntouchedDocuments(db: Db, ctx: LocationContext, readBefore: Date = TEMPLATES_UPDATED_AT): Promise<number> {
  requirePermission(ctx, "invoice:review");
  let queued = 0;
  for (const doc of await findRereadableDocuments(db, ctx, readBefore)) {
    try {
      await rereadInvoiceDocument(db, ctx, doc.invoiceId);
      queued++;
    } catch (e) {
      // Someone touched it between the scan and now; leave that file alone.
      if (!(e instanceof AppError)) throw e;
    }
  }
  return queued;
}

/**
 * Delete a mistaken upload: the file and every invoice read from it, so it can
 * simply be uploaded again.
 *
 * While nothing from the file has ever been posted, the drafts, their read jobs
 * and the file record are removed outright. Once an invoice from the file has been
 * approved (even if later reopened), the ledgers reference it and are append-only:
 * every live purchase posting and stock movement is reversed, its prices are taken
 * out of price history, and the invoices and file record are kept but marked
 * deleted, so they drop out of every list and total while the history stays whole.
 *
 * Reviewers may delete any upload that was never posted; people who can only
 * upload may delete their own. Deleting a posted upload takes an approver.
 */
export async function deleteInvoiceUpload(db: Db, storage: Storage, ctx: LocationContext, invoiceId: string) {
  requirePermission(ctx, "invoice:upload");
  const removed = await db.transaction(async (tx) => {
    const inv = await loadInvoice(tx, ctx, invoiceId);
    const [doc] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, inv.documentId), eq(documents.locationId, ctx.locationId), isNull(documents.deletedAt)))
      .for("update");
    if (!doc) throw new AppError("not_found", "Upload not found.");
    if (doc.uploadedBy !== ctx.userId) requirePermission(ctx, "invoice:review");

    const drafts = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.documentId, doc.id), eq(invoices.locationId, ctx.locationId), ne(invoices.status, "deleted")))
      .for("update");
    const ids = drafts.map((d) => d.id);
    const [running] = await tx
      .select({ id: importJobs.id })
      .from(importJobs)
      .where(and(eq(importJobs.documentId, doc.id), eq(importJobs.status, "running")))
      .limit(1);
    if (running || drafts.some((d) => d.status === "extracting")) {
      throw new AppError("invalid_state", "This file is being read right now. Try again in a few seconds.");
    }
    const [posted] = ids.length
      ? await tx.select({ id: purchasePostings.id }).from(purchasePostings).where(inArray(purchasePostings.invoiceId, ids)).limit(1)
      : [];
    const onBooks = !!posted || drafts.some((d) => LOCKED_STATUSES.includes(d.status));

    // Anything flagged as a copy of these invoices is no longer a copy of anything.
    if (ids.length) {
      await tx.update(invoices).set({ duplicateOfId: null }).where(and(inArray(invoices.duplicateOfId, ids), eq(invoices.locationId, ctx.locationId)));
    }

    if (!onBooks) {
      if (ids.length) await tx.delete(invoices).where(inArray(invoices.id, ids)); // lines cascade
      await tx.delete(importJobs).where(eq(importJobs.documentId, doc.id));
      await tx.delete(documents).where(eq(documents.id, doc.id));
      await audit(tx, ctx, "invoice.upload_deleted", "document", doc.id, { fileName: doc.originalName, sha256: doc.sha256, drafts: ids.length });
      return { storageKey: doc.storageKey, drafts: ids.length, fileName: doc.originalName };
    }

    requirePermission(ctx, "invoice:approve");
    const reversed = await reversePurchasePostings(tx, ctx, ids);
    let stockReversed = 0;
    for (const id of ids) stockReversed += await reverseMovements(tx, ctx, { prefix: `invoice:${id}:` });
    const lineIds = (await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(inArray(invoiceLines.invoiceId, ids))).map((l) => l.id);
    for (let i = 0; i < lineIds.length; i += 500) await tx.delete(priceHistory).where(inArray(priceHistory.invoiceLineId, lineIds.slice(i, i + 500)));
    for (const d of drafts) {
      await tx
        .update(invoices)
        .set({ status: "deleted", identityKey: null, duplicateOfId: null, version: d.version + 1, updatedAt: new Date() })
        .where(eq(invoices.id, d.id));
    }
    await tx.delete(importJobs).where(and(eq(importJobs.documentId, doc.id), ne(importJobs.status, "running")));
    await tx.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));
    await audit(tx, ctx, "invoice.upload_deleted", "document", doc.id, {
      fileName: doc.originalName,
      sha256: doc.sha256,
      drafts: ids.length,
      postingsReversed: reversed,
      stockReversed,
      wasPosted: drafts.filter((d) => LOCKED_STATUSES.includes(d.status)).map((d) => d.id),
    });
    return { storageKey: doc.storageKey, drafts: ids.length, fileName: doc.originalName };
  });
  // The database no longer points at the file; removing the object itself is best effort.
  await storage.delete(removed.storageKey).catch((e) => console.error("[storage] delete failed", removed.storageKey, e));
  return { drafts: removed.drafts, fileName: removed.fileName };
}

/** Post a reversal for every purchase posting of these invoices that has not been reversed yet. */
async function reversePurchasePostings(tx: DbOrTx, ctx: LocationContext, invoiceIds: string[]) {
  if (!invoiceIds.length) return 0;
  const live = await tx
    .select()
    .from(purchasePostings)
    .where(
      and(
        inArray(purchasePostings.invoiceId, invoiceIds),
        eq(purchasePostings.organizationId, ctx.organizationId),
        ne(purchasePostings.kind, "reversal"),
        sql`not exists (select 1 from purchase_postings r where r.reversal_of_id = "purchase_postings"."id")`,
      ),
    );
  if (!live.length) return 0;
  await tx
    .insert(purchasePostings)
    .values(
      live.map((p) => ({
        organizationId: p.organizationId,
        locationId: p.locationId,
        invoiceId: p.invoiceId,
        invoiceLineId: p.invoiceLineId,
        vendorId: p.vendorId,
        businessDate: p.businessDate,
        category: p.category,
        kind: "reversal" as const,
        amount: D(p.amount).negated().toString(),
        sourceKey: `reversal:${p.id}`,
        reversalOfId: p.id,
        postedBy: ctx.userId,
      })),
    )
    .onConflictDoNothing({ target: purchasePostings.sourceKey });
  return live.length;
}

/** Most invoices one bulk delete may name. */
export const MAX_BULK_DELETE = 200;

/**
 * Delete the uploads behind several invoices (e.g. a batch uploaded by mistake).
 * Each file is deleted on its own, with the same rules as a single delete; files
 * that can't be deleted are skipped and reported, never partly removed.
 */
export async function deleteInvoiceUploads(db: Db, storage: Storage, ctx: LocationContext, invoiceIds: string[]) {
  requirePermission(ctx, "invoice:upload");
  const ids = [...new Set(invoiceIds)];
  if (ids.length > MAX_BULK_DELETE) throw new AppError("bad_request", `Select ${MAX_BULK_DELETE} or fewer invoices at a time.`);
  // Resolve each invoice to its file first, so several invoices from one file delete it once.
  const rows = ids.length
    ? await db
        .select({ id: invoices.id, documentId: invoices.documentId })
        .from(invoices)
        .where(and(inArray(invoices.id, ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i))), eq(invoices.organizationId, ctx.organizationId), eq(invoices.locationId, ctx.locationId)))
    : [];
  const byDocument = new Map<string, string>();
  for (const r of rows) if (!byDocument.has(r.documentId)) byDocument.set(r.documentId, r.id);

  let filesDeleted = 0;
  let invoicesDeleted = 0;
  const skipped: { fileName: string | null; reason: string }[] = [];
  for (const invoiceId of byDocument.values()) {
    try {
      const r = await deleteInvoiceUpload(db, storage, ctx, invoiceId);
      filesDeleted++;
      invoicesDeleted += r.drafts;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      const [doc] = await db
        .select({ name: documents.originalName })
        .from(documents)
        .innerJoin(invoices, eq(invoices.documentId, documents.id))
        .where(eq(invoices.id, invoiceId));
      skipped.push({ fileName: doc?.name ?? null, reason: e.message });
    }
  }
  return { filesDeleted, invoicesDeleted, skipped };
}

/**
 * Fill in categories nobody has chosen yet on open drafts from a vendor, from what
 * was chosen before for the same product: first the saved vendor SKU, then (for
 * lines without a SKU) the most recent posted line with the same description.
 * Never overwrites a category already on a line. Returns how many lines it filled.
 */
export async function fillKnownCategories(tx: DbOrTx, organizationId: string, vendorId: string, invoiceIds?: string[]) {
  if (invoiceIds && invoiceIds.length === 0) return 0;
  const onlyThese = invoiceIds ? sql`and i.id in (${sql.join(invoiceIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  const bySku = await tx.execute(sql`
    update invoice_lines l
       set category = vp.category, vendor_product_id = vp.id, updated_at = now()
      from invoices i, vendor_products vp
     where l.invoice_id = i.id
       and i.organization_id = ${organizationId} and i.vendor_id = ${vendorId}
       and i.status in ('needs_review', 'duplicate') ${onlyThese}
       and l.category is null and l.sku is not null
       and vp.vendor_id = ${vendorId} and vp.organization_id = ${organizationId} and vp.sku = l.sku
  `);
  const byDescription = await tx.execute(sql`
    update invoice_lines l
       set category = src.category, updated_at = now()
      from invoices i,
           (select distinct on (lower(btrim(pl.description))) lower(btrim(pl.description)) as d, pl.category
              from invoice_lines pl
              join invoices pi on pi.id = pl.invoice_id
             where pi.organization_id = ${organizationId} and pi.vendor_id = ${vendorId} and pi.status = 'posted'
               and pl.category is not null and pl.description is not null and not pl.removed
             order by lower(btrim(pl.description)), pi.updated_at desc) src
     where l.invoice_id = i.id
       and i.organization_id = ${organizationId} and i.vendor_id = ${vendorId}
       and i.status in ('needs_review', 'duplicate') ${onlyThese}
       and l.category is null and l.description is not null
       and lower(btrim(l.description)) = src.d
  `);
  return (bySku.rowCount ?? 0) + (byDescription.rowCount ?? 0);
}
