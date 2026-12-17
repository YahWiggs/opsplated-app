"use client";
import { useState, useTransition } from "react";
import { reopenAction, retryAction } from "../actions";

export function InvoiceActions({ locationId, invoiceId, status, canApprove }: { locationId: string; invoiceId: string; status: string; canApprove: boolean }) {
  const [pending, start] = useTransition();
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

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
