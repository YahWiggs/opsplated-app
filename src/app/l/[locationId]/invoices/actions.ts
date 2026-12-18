"use server";
import { refresh } from "next/cache";
import { after } from "next/server";
import { getDb } from "@/db/client";
import { requeueExtraction, runPendingJobs } from "@/server/jobs";
import { isAppError } from "@/server/errors";
import { approveAndPostInvoice, deleteInvoiceUpload, deleteInvoiceUploads, reopenInvoice, rereadInvoiceDocument, rereadUntouchedDocuments, ReviewInput, saveInvoiceReview } from "@/server/services/invoices";
import { requireLocationCtx } from "@/server/session";
import { getStorage } from "@/server/storage";

export type ActionResult = { ok: true; version?: number } | { ok: false; message: string; details?: unknown };

async function guard(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    const r = await fn();
    refresh();
    return r;
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message, details: e.details };
    if (e instanceof Error && e.name === "ZodError") return { ok: false, message: "Some values are not valid." };
    throw e;
  }
}

export async function saveReviewAction(locationId: string, invoiceId: string, input: ReviewInput): Promise<ActionResult> {
  return guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:review");
    const inv = await saveInvoiceReview(db, ctx, invoiceId, input);
    return { ok: true, version: inv.version };
  });
}

export async function approveAction(locationId: string, invoiceId: string, expectedVersion: number, duplicateOverrideReason?: string): Promise<ActionResult> {
  return guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:approve");
    await approveAndPostInvoice(db, ctx, invoiceId, { expectedVersion, duplicateOverrideReason });
    return { ok: true };
  });
}

export async function reopenAction(locationId: string, invoiceId: string, reason: string): Promise<ActionResult> {
  return guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:approve");
    await reopenInvoice(db, ctx, invoiceId, reason);
    return { ok: true };
  });
}

export async function retryAction(locationId: string, invoiceId: string): Promise<ActionResult> {
  return guard(async () => {
    const { ctx } = await requireLocationCtx(locationId, "invoice:upload");
    const ok = await requeueExtraction(getDb(), ctx.organizationId, ctx.locationId, invoiceId);
    if (!ok) return { ok: false, message: "Only invoices that couldn't be read can be retried." };
    await runPendingJobs(getDb(), getStorage(), 1);
    return { ok: true };
  });
}

export async function rereadAction(locationId: string, invoiceId: string): Promise<ActionResult & { invoiceId?: string }> {
  let keptId: string | undefined;
  const r = await guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:review");
    keptId = (await rereadInvoiceDocument(db, ctx, invoiceId)).invoiceId;
    // Large exports can take a while; read in the background after responding.
    after(() => runPendingJobs(getDb(), getStorage(), 1).catch((e) => console.error("[jobs]", e)));
    return { ok: true };
  });
  return r.ok ? { ...r, invoiceId: keptId } : r;
}

export async function rereadAllAction(locationId: string): Promise<ActionResult & { queued?: number }> {
  let queued = 0;
  const r = await guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:review");
    queued = await rereadUntouchedDocuments(db, ctx);
    after(() => runPendingJobs(getDb(), getStorage(), queued).catch((e) => console.error("[jobs]", e)));
    return { ok: true };
  });
  return r.ok ? { ...r, queued } : r;
}

export async function deleteUploadAction(locationId: string, invoiceId: string): Promise<ActionResult> {
  return guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:upload");
    await deleteInvoiceUpload(db, getStorage(), ctx, invoiceId);
    return { ok: true };
  });
}

export async function deleteUploadsAction(
  locationId: string,
  invoiceIds: string[],
): Promise<ActionResult & { filesDeleted?: number; invoicesDeleted?: number; skipped?: { fileName: string | null; reason: string }[] }> {
  let result: Awaited<ReturnType<typeof deleteInvoiceUploads>> | undefined;
  const r = await guard(async () => {
    const { ctx, db } = await requireLocationCtx(locationId, "invoice:upload");
    if (!Array.isArray(invoiceIds) || invoiceIds.some((i) => typeof i !== "string")) return { ok: false, message: "Invalid selection." };
    result = await deleteInvoiceUploads(db, getStorage(), ctx, invoiceIds);
    return { ok: true };
  });
  return r.ok && result ? { ...r, ...result } : r;
}
