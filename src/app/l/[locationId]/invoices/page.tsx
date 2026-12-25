import type { Metadata } from "next";
import Link from "next/link";
import { Uploader } from "@/components/Uploader";
import { StatusPill, shortDate, usd } from "@/lib/format";
import { canOfferUploadDelete, findRereadableDocuments, listInvoices } from "@/server/services/invoices";
import { BulkDelete } from "./BulkDelete";
import { DeleteUploadButton } from "./DeleteUploadButton";
import { can } from "@/server/access";
import { RereadAllButton } from "./RereadAllButton";
import { requireLocationCtx } from "@/server/session";
import { isAiExtractionEnabled } from "@/server/extraction/aiExtractor";
import { InvoiceStatus } from "@/domain/invoices/types";

export const metadata: Metadata = { title: "Invoices" };

const OPEN: InvoiceStatus[] = ["uploaded", "extracting", "needs_review", "duplicate", "failed"];

export default async function Invoices({ params, searchParams }: PageProps<"/l/[locationId]/invoices">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["invoice:upload", "invoice:review", "invoice:approve"]);
  const filter = sp.status === "open" ? OPEN : sp.status === "posted" ? (["posted"] as InvoiceStatus[]) : undefined;
  const rows = await listInvoices(db, ctx, { status: filter, limit: 200 });
  const base = `/l/${locationId}/invoices`;
  const ai = isAiExtractionEnabled();
  const deletable = new Set(rows.filter((r) => canOfferUploadDelete(ctx, r.status, r.uploadedBy)).map((r) => r.id));
  const rereadable = can(ctx, "invoice:review") ? (await findRereadableDocuments(db, ctx)).length : 0;

  return (
    <div className="stack">
      <h1>Invoices</h1>
      <Uploader
        endpoint={`/api/locations/${locationId}/invoices`}
        accept=".pdf,.csv,.xlsx,image/jpeg,image/png"
        allowCamera
        label="Upload supplier invoices"
        next={{ key: "invoice", prefix: base }}
      />
      <p className="small muted">
        CSV and Excel exports from your vendor are read automatically.{" "}
        {ai ? "PDFs and photos are read automatically and always go to review." : "PDFs and photos are stored and you enter the lines on the review screen."}
      </p>
      {rereadable > 0 && <RereadAllButton locationId={locationId} count={rereadable} />}
      <div className="row" role="tablist">
        <Link className={`btn small ${!filter ? "" : "secondary"}`} href={base}>All</Link>
        <Link className={`btn small ${sp.status === "open" ? "" : "secondary"}`} href={`${base}?status=open`}>Needs attention</Link>
        <Link className={`btn small ${sp.status === "posted" ? "" : "secondary"}`} href={`${base}?status=posted`}>Posted</Link>
      </div>
      {rows.length === 0 ? (
        <div className="card muted">No invoices here yet.</div>
      ) : (
        <BulkDelete locationId={locationId}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  {deletable.size > 0 && <input type="checkbox" data-bulk-all aria-label="Select all invoices that can be deleted" />}
                </th>
                <th>Status</th><th>Vendor</th><th>Invoice #</th><th>Delivered</th><th className="num">Total</th><th>File</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    {deletable.has(r.id) && (
                      <input type="checkbox" data-bulk-row data-doc={r.documentId} value={r.id} aria-label={`Select ${r.invoiceNumber ?? r.fileName}`} />
                    )}
                  </td>
                  <td><StatusPill status={r.status} /></td>
                  <td><Link href={`${base}/${r.id}`}>{r.vendorName ?? "Unknown vendor"}</Link>{r.isCreditMemo && <span className="pill" style={{ marginLeft: 6 }}>Credit</span>}</td>
                  <td>{r.invoiceNumber ?? "—"}</td>
                  <td>{shortDate(r.deliveryDate)}</td>
                  <td className="num">{usd(r.total)}</td>
                  <td className="small muted">{r.fileName}</td>
                  <td>
                    {deletable.has(r.id) && (
                      <DeleteUploadButton locationId={locationId} invoiceId={r.id} fileName={r.fileName} invoiceCount={r.fileInvoiceCount} posted={r.status === "posted" || r.status === "approved"} compact />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </BulkDelete>
      )}
    </div>
  );
}
