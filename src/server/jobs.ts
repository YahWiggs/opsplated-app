import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { hostname } from "node:os";
import type { Db } from "@/db/client";
import { documents, importJobs, invoices } from "@/db/schema";
import { KNOWN_TEMPLATES, TooManyInvoicesError, extractTabularInvoices, pickTemplate } from "@/domain/invoices/tabularExtractor";
import { ExtractedInvoice, emptyField } from "@/domain/invoices/types";
import { parseCsvTable, parseXlsxTable } from "@/domain/spreadsheets";
import { extractInvoiceWithAi, isAiExtractionEnabled, NotAnInvoiceError } from "./extraction/aiExtractor";
import { applyExtraction } from "./services/invoices";
import type { Storage } from "./storage";

/**
 * Postgres-backed job queue. Jobs are claimed with FOR UPDATE SKIP LOCKED so
 * several workers can run safely. Failures retry with backoff; after
 * max_attempts a job is "dead" and its invoice is marked failed with an
 * actionable message. Stale "running" jobs (crashed worker) are reclaimed.
 */

const WORKER_ID = `${hostname()}:${process.pid}`;
const STALE_AFTER_MINUTES = 10;

type JobRow = typeof importJobs.$inferSelect;

export async function claimJobs(db: Db, limit = 5): Promise<JobRow[]> {
  const res = await db.execute(sql`
    update import_jobs set status = 'running', locked_at = now(), locked_by = ${WORKER_ID},
      attempts = attempts + 1, updated_at = now()
    where id in (
      select id from import_jobs
      where (status = 'queued' and run_after <= now())
         or (status = 'running' and locked_at < now() - (${STALE_AFTER_MINUTES} || ' minutes')::interval)
      order by run_after
      limit ${limit}
      for update skip locked
    )
    returning id`);
  const ids = (res.rows as { id: string }[]).map((r) => r.id);
  if (!ids.length) return [];
  return db.select().from(importJobs).where(inArray(importJobs.id, ids));
}

function emptyExtraction(): ExtractedInvoice {
  return {
    extractor: "manual",
    extractorVersion: "1",
    vendorName: emptyField(),
    invoiceNumber: emptyField(),
    deliveryDate: emptyField(),
    subtotal: emptyField(),
    tax: emptyField(),
    fees: emptyField(),
    discount: emptyField(),
    total: emptyField(),
    isCreditMemo: false,
    lines: [],
  };
}

const KNOWN_HEADERS = [
  ...new Set(KNOWN_TEMPLATES.flatMap((t) => [...Object.values(t.lineColumns).flat(), ...Object.values(t.headerColumns).flat()] as string[])),
];

const NO_ITEMS_NOTE =
  "No item rows were recognized. This file may be an order list or summary without products. Upload the vendor's invoice detail export, or enter the lines by hand.";

/**
 * Read an uploaded invoice file. A spreadsheet export can hold many invoices;
 * each one comes back as its own draft, in file order.
 */
export async function extractInvoiceDocument(bytes: Uint8Array, mime: string): Promise<{ extractions: ExtractedInvoice[]; note: string | null }> {
  if (mime === "text/csv" || mime.includes("spreadsheetml")) {
    const table = mime === "text/csv" ? parseCsvTable(bytes, KNOWN_HEADERS) : await parseXlsxTable(bytes, KNOWN_HEADERS);
    const template = pickTemplate(table.headers);
    const hints: Record<string, { raw: string; row: number; column: string }> = {};
    for (const p of table.preamble) {
      for (const [key, names] of Object.entries(template.headerColumns)) {
        if (!hints[key] && names!.some((n) => n.toLowerCase() === p.label.toLowerCase())) hints[key] = { raw: p.value, row: p.row, column: p.column };
      }
    }
    try {
      const extractions = extractTabularInvoices({ rows: table.rows, headers: table.headers, firstRowNumber: table.firstRowNumber, headerHints: hints }, template);
      const empty = extractions.every((x) => x.lines.length === 0);
      return { extractions, note: empty ? NO_ITEMS_NOTE : null };
    } catch (e) {
      if (e instanceof TooManyInvoicesError) return { extractions: [emptyExtraction()], note: e.message };
      throw e;
    }
  }
  if (mime === "application/pdf" || mime === "image/jpeg" || mime === "image/png") {
    if (!isAiExtractionEnabled()) {
      return { extractions: [emptyExtraction()], note: "Automatic reading of PDFs and photos is not turned on. Enter the invoice by hand, or upload the vendor's CSV/Excel export." };
    }
    return { extractions: [await extractInvoiceWithAi(bytes, mime)], note: null };
  }
  throw new Error(`Unsupported document type ${mime}`);
}

async function runExtractInvoice(db: Db, storage: Storage, job: JobRow) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, job.documentId));
  const docInvoices = await db.select().from(invoices).where(eq(invoices.documentId, job.documentId)).orderBy(asc(invoices.createdAt), asc(invoices.id));
  if (!doc || !docInvoices.length) throw new Error("Document or invoice missing");
  for (const inv of docInvoices) {
    if (inv.status === "uploaded" || inv.status === "failed") {
      await db.update(invoices).set({ status: "extracting", updatedAt: new Date() }).where(and(eq(invoices.id, inv.id), eq(invoices.status, inv.status)));
      inv.status = "extracting";
    }
  }
  const pending = docInvoices.filter((i) => i.status === "extracting");
  if (!pending.length) return; // already extracted
  const bytes = await storage.get(doc.storageKey);
  try {
    const { extractions, note } = await extractInvoiceDocument(bytes, doc.mime);
    await applyExtractions(db, doc.id, docInvoices, extractions, note);
  } catch (e) {
    if (e instanceof NotAnInvoiceError) {
      await applyExtractions(db, doc.id, docInvoices, [emptyExtraction()], e.message);
      return;
    }
    throw e;
  }
}

/**
 * Give each extracted invoice its own draft. The upload created one invoice
 * row; a multi-invoice file gets one more row per extra invoice. Safe to
 * re-run after a crash: drafts already filled (matched by invoice number)
 * are skipped and only the missing ones are created and filled.
 */
async function applyExtractions(
  db: Db,
  documentId: string,
  docInvoices: (typeof invoices.$inferSelect)[],
  extractions: ExtractedInvoice[],
  note: string | null,
) {
  const done = new Set(docInvoices.filter((i) => i.status !== "extracting" && i.invoiceNumber).map((i) => i.invoiceNumber));
  const todo = extractions.filter((x) => !x.invoiceNumber.value || !done.has(x.invoiceNumber.value));
  const slots = docInvoices.filter((i) => i.status === "extracting");
  if (todo.length > slots.length) {
    const first = docInvoices[0];
    const extra = await db
      .insert(invoices)
      .values(
        Array.from({ length: todo.length - slots.length }, () => ({
          organizationId: first.organizationId,
          locationId: first.locationId,
          documentId,
          status: "extracting" as const,
        })),
      )
      .returning();
    slots.push(...extra);
  }
  for (let i = 0; i < todo.length; i++) {
    await applyExtraction(db, slots[i].id, todo[i]);
    if (note) await db.update(invoices).set({ extractionError: note }).where(eq(invoices.id, slots[i].id));
  }
  // A re-read that finds fewer invoices than before: leftover drafts never got data, so remove them.
  // Keep at least one invoice per document so the file stays reachable.
  const leftovers = slots.slice(Math.max(todo.length, done.size ? 0 : 1)).map((l) => l.id);
  if (leftovers.length) {
    await db.delete(invoices).where(and(inArray(invoices.id, leftovers), eq(invoices.status, "extracting")));
  }
}

export async function runJob(db: Db, storage: Storage, job: JobRow) {
  try {
    if (job.type === "extract_invoice") await runExtractInvoice(db, storage, job);
    else throw new Error(`Unknown job type ${job.type}`);
    await db.update(importJobs).set({ status: "succeeded", error: null, lockedAt: null, updatedAt: new Date() }).where(eq(importJobs.id, job.id));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const dead = job.attempts >= job.maxAttempts;
    const backoffSeconds = 30 * 2 ** (job.attempts - 1);
    await db
      .update(importJobs)
      .set({
        status: dead ? "dead" : "queued",
        error: message.slice(0, 2000),
        lockedAt: null,
        runAfter: new Date(Date.now() + backoffSeconds * 1000),
        updatedAt: new Date(),
      })
      .where(eq(importJobs.id, job.id));
    if (dead && job.type === "extract_invoice") {
      await db
        .update(invoices)
        .set({ status: "failed", extractionError: "We couldn't read this file after several tries. Retry, or enter it by hand.", updatedAt: new Date() })
        .where(eq(invoices.documentId, job.documentId));
    }
    console.error(`[jobs] ${job.type} ${job.id} attempt ${job.attempts} failed: ${message}`);
  }
}

export async function runPendingJobs(db: Db, storage: Storage, maxJobs = 20) {
  let done = 0;
  while (done < maxJobs) {
    const jobs = await claimJobs(db, Math.min(5, maxJobs - done));
    if (!jobs.length) break;
    for (const job of jobs) await runJob(db, storage, job);
    done += jobs.length;
  }
  return done;
}

/** Re-queue extraction for a failed invoice. */
export async function requeueExtraction(db: Db, organizationId: string, locationId: string, invoiceId: string) {
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, organizationId), eq(invoices.locationId, locationId)));
  if (!inv || inv.status !== "failed") return false;
  await db.insert(importJobs).values({ organizationId, locationId, documentId: inv.documentId, type: "extract_invoice" });
  return true;
}
