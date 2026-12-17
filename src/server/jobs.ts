import { and, eq, inArray, sql } from "drizzle-orm";
import { hostname } from "node:os";
import type { Db } from "@/db/client";
import { documents, importJobs, invoices } from "@/db/schema";
import { GENERIC_TEMPLATE, extractTabularInvoice } from "@/domain/invoices/tabularExtractor";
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
  ...Object.values(GENERIC_TEMPLATE.lineColumns).flat(),
  ...Object.values(GENERIC_TEMPLATE.headerColumns).flat(),
] as string[];

export async function extractInvoiceDocument(bytes: Uint8Array, mime: string): Promise<{ extraction: ExtractedInvoice; note: string | null }> {
  if (mime === "text/csv" || mime.includes("spreadsheetml")) {
    const table = mime === "text/csv" ? parseCsvTable(bytes, KNOWN_HEADERS) : await parseXlsxTable(bytes, KNOWN_HEADERS);
    const hints: Record<string, { raw: string; row: number; column: string }> = {};
    for (const p of table.preamble) {
      for (const [key, names] of Object.entries(GENERIC_TEMPLATE.headerColumns)) {
        if (!hints[key] && names!.some((n) => n.toLowerCase() === p.label.toLowerCase())) hints[key] = { raw: p.value, row: p.row, column: p.column };
      }
    }
    const extraction = extractTabularInvoice({ rows: table.rows, headers: table.headers, firstRowNumber: table.firstRowNumber, headerHints: hints });
    return { extraction, note: extraction.lines.length ? null : "No item rows were recognized. Check the column headings or enter lines by hand." };
  }
  if (mime === "application/pdf" || mime === "image/jpeg" || mime === "image/png") {
    if (!isAiExtractionEnabled()) {
      return { extraction: emptyExtraction(), note: "Automatic reading of PDFs and photos is not turned on. Enter the invoice by hand, or upload the vendor's CSV/Excel export." };
    }
    return { extraction: await extractInvoiceWithAi(bytes, mime), note: null };
  }
  throw new Error(`Unsupported document type ${mime}`);
}

async function runExtractInvoice(db: Db, storage: Storage, job: JobRow) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, job.documentId));
  const [inv] = await db.select().from(invoices).where(eq(invoices.documentId, job.documentId));
  if (!doc || !inv) throw new Error("Document or invoice missing");
  if (inv.status === "uploaded" || inv.status === "failed") {
    await db.update(invoices).set({ status: "extracting", updatedAt: new Date() }).where(and(eq(invoices.id, inv.id), eq(invoices.status, inv.status)));
  } else if (inv.status !== "extracting") {
    return; // already extracted
  }
  const bytes = await storage.get(doc.storageKey);
  try {
    const { extraction, note } = await extractInvoiceDocument(bytes, doc.mime);
    await applyExtraction(db, inv.id, extraction);
    if (note) await db.update(invoices).set({ extractionError: note }).where(eq(invoices.id, inv.id));
  } catch (e) {
    if (e instanceof NotAnInvoiceError) {
      await applyExtraction(db, inv.id, emptyExtraction());
      await db.update(invoices).set({ extractionError: e.message }).where(eq(invoices.id, inv.id));
      return;
    }
    throw e;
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
