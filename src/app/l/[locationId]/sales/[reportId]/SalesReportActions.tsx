"use client";
import { useState, useTransition } from "react";
import { approveSalesAction, rejectSalesAction } from "../actions";

export function SalesReportActions({ locationId, reportId, version, hasConflicts }: { locationId: string; reportId: string; version: number; hasConflicts: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const run = (fn: () => Promise<{ ok: boolean; message?: string } | null>) =>
    start(async () => {
      const r = await fn();
      if (r && !r.ok) setMsg(r.message ?? "Something went wrong.");
    });
  return (
    <div className="card stack">
      {hasConflicts ? (
        <>
          <label className="check"><input type="checkbox" checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)} /> Replace the overlapping approved sales with this report. The old report is kept for the record but no longer counted.</label>
          <div className="row">
            <button className="btn" disabled={pending || !confirmReplace} onClick={() => run(() => approveSalesAction(locationId, reportId, version, true))}>Replace and approve</button>
            <button className="btn secondary" disabled={pending} onClick={() => run(() => rejectSalesAction(locationId, reportId))}>Reject this report</button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="btn" disabled={pending} onClick={() => run(() => approveSalesAction(locationId, reportId, version, false))}>Approve</button>
          <button className="btn secondary" disabled={pending} onClick={() => run(() => rejectSalesAction(locationId, reportId))}>Reject</button>
        </div>
      )}
      {msg && <p className="notice bad" role="alert">{msg}</p>}
    </div>
  );
}
