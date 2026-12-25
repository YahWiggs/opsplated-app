import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { canOfferUploadDelete, getInvoiceForReview } from "@/server/services/invoices";
import { requireLocationCtx } from "@/server/session";
import { getStorage } from "@/server/storage";
import { StatusPill } from "@/lib/format";
import { ReviewEditor } from "./ReviewEditor";
import { InvoiceActions } from "./InvoiceActions";
import { DeleteUploadButton } from "../DeleteUploadButton";

export const metadata: Metadata = { title: "Review invoice" };

export default async function InvoicePage({ params }: PageProps<"/l/[locationId]/invoices/[invoiceId]">) {
  const { locationId, invoiceId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["invoice:upload", "invoice:review", "invoice:approve"]);
  const storage = getStorage();
  const view = await getInvoiceForReview(db, storage, ctx, invoiceId);
  const inv = view.invoice;
  const editable = (inv.status === "needs_review" || inv.status === "duplicate") && can(ctx, "invoice:review");

  let preview: React.ReactNode;
  if (view.document.mime === "application/pdf") preview = <iframe src={view.document.url} title="Original invoice" />;
  else if (view.document.mime.startsWith("image/")) preview = <img src={view.document.url} alt="Original invoice" />; // eslint-disable-line @next/next/no-img-element
  else if (view.document.mime === "text/csv") {
    const text = new TextDecoder().decode((await storage.get(view.document.storageKey)).slice(0, 2_000_000));
    const all = text.split(/\r?\n/);
    // A file with many invoices: show the heading row and this invoice's rows only.
    const mine = view.document.invoiceCount > 1 ? sourceRows(view.lines) : null;
    const shown = all
      .map((l, i) => ({ n: i + 1, l }))
      .filter(({ n }) => !mine || mine.size === 0 || n === 1 || mine.has(n))
      .slice(0, 3000);
    preview = <pre aria-label={view.document.name}>{shown.map(({ n, l }) => `${String(n).padStart(4)}  ${l}`).join("\n")}</pre>;
  } else preview = <div className="stack" style={{ padding: 16 }}><p>Spreadsheet: {view.document.name}</p><a className="btn secondary" href={view.document.url}>Download original</a><p className="small muted">Row numbers on each line point to the source row.</p></div>;

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <Link href={`/l/${locationId}/invoices`} className="small">← Invoices</Link>
          <h1>{inv.invoiceNumber ? `Invoice ${inv.invoiceNumber}` : "Invoice"} <StatusPill status={inv.status} /></h1>
          <p className="muted small">
            {view.document.name}
            {view.document.invoiceCount > 1 && <> · one of {view.document.invoiceCount} invoices in this file</>}
          </p>
        </div>
        <InvoiceActions
          locationId={locationId}
          invoiceId={inv.id}
          status={inv.status}
          canApprove={can(ctx, "invoice:approve")}
          canReview={can(ctx, "invoice:review")}
          fileName={view.document.name}
          invoiceCount={view.document.invoiceCount}
        />
        {canOfferUploadDelete(ctx, inv.status, view.document.uploadedBy) && (
          <DeleteUploadButton
            locationId={locationId}
            invoiceId={inv.id}
            fileName={view.document.name}
            invoiceCount={view.document.invoiceCount}
            posted={inv.status === "posted" || inv.status === "approved"}
            redirectTo={`/l/${locationId}/invoices`}
          />
        )}
      </div>
      {inv.extractionError && <div className="notice warn">{inv.extractionError}</div>}
      {(inv.status === "uploaded" || inv.status === "extracting") && <div className="notice info">Reading this file. Refresh in a few seconds.</div>}
      {inv.status === "duplicate" && (
        <div className="notice bad">
          This looks like an invoice that was already entered{inv.duplicateOfId && <> (<Link href={`/l/${locationId}/invoices/${inv.duplicateOfId}`}>see the earlier one</Link>)</>}. Approving it would count the purchase twice. A manager can approve it anyway with a reason.
        </div>
      )}
      <div className="review">
        <div className="doc">{preview}</div>
        <ReviewEditor
          // Remount after each save so server-filled values (e.g. known categories) show up.
          key={`${inv.id}:${inv.version}`}
          locationId={locationId}
          editable={editable}
          canApprove={can(ctx, "invoice:approve")}
          invoice={{
            id: inv.id, version: inv.version, status: inv.status, vendorId: inv.vendorId, vendorNameRaw: inv.vendorNameRaw,
            invoiceNumber: inv.invoiceNumber, deliveryDate: inv.deliveryDate, subtotal: inv.subtotal, tax: inv.tax, fees: inv.fees,
            discount: inv.discount, total: inv.total, isCreditMemo: inv.isCreditMemo, goodsReturned: inv.goodsReturned,
          }}
          lines={view.lines.map((l) => ({
            lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize,
            unitPrice: l.unitPrice, lineTotal: l.lineTotal, catchWeight: l.catchWeight, category: l.category, confidence: l.confidence,
            sourceRow: (l.raw as { lineTotal?: { source?: { row?: number | null; page?: number | null } } } | null)?.lineTotal?.source ?? null,
          }))}
          vendors={view.vendors}
          reconciliation={view.reconciliation}
        />
      </div>
    </div>
  );
}

function sourceRows(lines: { raw: unknown }[]): Set<number> {
  const rows = new Set<number>();
  for (const l of lines) {
    const row = (l.raw as { sku?: { source?: { row?: number | null } } } | null)?.sku?.source?.row;
    if (typeof row === "number") rows.add(row);
  }
  return rows;
}
