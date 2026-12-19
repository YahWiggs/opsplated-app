"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { reopenAction, rereadAction, retryAction } from "../actions";

export function InvoiceActions({
  locationId,
  invoiceId,
  status,
  canApprove,
  canReview,
  fileName,
  invoiceCount,
}: {
  locationId: string;
  invoiceId: string;
  status: string;
  canApprove: boolean;
  canReview: boolean;
  fileName: string;
  invoiceCount: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [reopening, setReopening] = useState(false);
  const [confirmReread, setConfirmReread] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  if ((status === "needs_review" || status === "duplicate") && canReview) {
    if (!confirmReread) {
      return (
        <button className="btn secondary" onClick={() => setConfirmReread(true)}>
          Read file again
        </button>
      );
    }
    return (
      <div className="stack" style={{ maxWidth: 360 }}>
        <p className="small">
          {invoiceCount > 1
            ? `This removes all ${invoiceCount} drafts from ${fileName} and reads the file again. Changes you made to those drafts will be lost.`
            : `This reads ${fileName} again. Changes you made to this draft will be lost.`}
        </p>
        <div className="row">
          <button
            className="btn"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await rereadAction(locationId, invoiceId);
                if (!r.ok) setError(r.message);
                else router.push(r.invoiceId && r.invoiceId !== invoiceId ? `/l/${locationId}/invoices/${r.invoiceId}` : `/l/${locationId}/invoices`);
              })
            }
          >
            Read again
          </button>
          <button type="button" className="btn secondary" onClick={() => setConfirmReread(false)}>Cancel</button>
        </div>
        {error && <span className="small" style={{ color: "var(--bad)" }}>{error}</span>}
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="row">
        <button className="btn secondary" disabled={pending} onClick={() => start(async () => { const r = await retryAction(locationId, invoiceId); if (!r.ok) setError(r.message); })}>
          Try reading again
        </button>
        {error && <span className="small" style={{ color: "var(--bad)" }}>{error}</span>}
      </div>
    );
  }
  if (status === "posted" && canApprove) {
    return reopening ? (
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await reopenAction(locationId, invoiceId, reason);
            if (!r.ok) setError(r.message);
            else setReopening(false);
          });
        }}
      >
        <input aria-label="Reason for correction" placeholder="Why does this need correcting?" value={reason} onChange={(e) => setReason(e.target.value)} required style={{ minWidth: 240 }} />
        <button className="btn danger" disabled={pending}>Reopen</button>
        <button type="button" className="btn secondary" onClick={() => setReopening(false)}>Cancel</button>
        {error && <span className="small" style={{ color: "var(--bad)" }}>{error}</span>}
      </form>
    ) : (
      <button className="btn secondary" onClick={() => setReopening(true)}>Correct this invoice</button>
    );
  }
  return null;
}
