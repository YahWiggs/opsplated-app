"use client";
import { useState, useTransition } from "react";
import { approveLaborAction, rejectLaborAction, rereadLaborAction } from "../actions";

export function LaborReportActions({ locationId, reportId, version, hasConflicts }: { locationId: string; reportId: string; version: number; hasConflicts: boolean }) {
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
      <p className="small muted">Approving adds this labor to your labor cost and adds anyone new to the staff list for tips.</p>
      {hasConflicts ? (
        <>
          <label className="check"><input type="checkbox" checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)} /> Replace the overlapping approved labor with this file. The old file is kept for the record but no longer counted.</label>
          <div className="row">
            <button className="btn" disabled={pending || !confirmReplace} onClick={() => run(() => approveLaborAction(locationId, reportId, version, true))}>Replace and approve</button>
            <button className="btn secondary" disabled={pending} onClick={() => run(() => rejectLaborAction(locationId, reportId))}>Reject this file</button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="btn" disabled={pending} onClick={() => run(() => approveLaborAction(locationId, reportId, version, false))}>Approve</button>
          <button className="btn secondary" disabled={pending} onClick={() => run(() => rejectLaborAction(locationId, reportId))}>Reject</button>
        </div>
      )}
      <p className="small muted">
        Numbers look wrong?{" "}
        <button type="button" className="small" style={{ background: "none", border: 0, padding: 0, color: "var(--teal)", textDecoration: "underline", cursor: "pointer" }} disabled={pending} onClick={() => run(() => rereadLaborAction(locationId, reportId, version))}>
          Read the file again
        </button>{" "}
        to re-check the uploaded file with the latest importer, without uploading it again.
      </p>
      {msg && <p className="notice bad" role="alert">{msg}</p>}
    </div>
  );
}
