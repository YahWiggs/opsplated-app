import { after } from "next/server";
import { getDb } from "@/db/client";
import { MAX_UPLOAD_BYTES } from "@/domain/files";
import { readUpload, withLocationApi } from "@/server/api";
import { runPendingJobs } from "@/server/jobs";
import { listInvoices, uploadInvoiceDocument } from "@/server/services/invoices";
import { getStorage } from "@/server/storage";

export const maxDuration = 120;

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/invoices">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "invoice:upload", async (ctx) => {
    const { file, bytes } = await readUpload(req, MAX_UPLOAD_BYTES);
    const inv = await uploadInvoiceDocument(getDb(), getStorage(), ctx, { bytes, name: file.name });
    // Start reading right away; the cron/worker picks up anything this misses.
    after(() => runPendingJobs(getDb(), getStorage(), 5).catch((e) => console.error("[jobs]", e)));
    return { invoice: { id: inv.id, status: inv.status } };
  });
}

export async function GET(req: Request, { params }: RouteContext<"/api/locations/[locationId]/invoices">) {
  const { locationId } = await params;
  const url = new URL(req.url);
  return withLocationApi(locationId, "location:read", async (ctx) => ({
    invoices: await listInvoices(getDb(), ctx, {
      limit: Number(url.searchParams.get("limit") ?? 50),
      offset: Number(url.searchParams.get("offset") ?? 0),
    }),
  }));
}
