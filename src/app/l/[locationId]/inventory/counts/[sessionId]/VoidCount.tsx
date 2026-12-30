"use client";
import { useState, useTransition } from "react";
import { voidCountAction } from "../../actions";

export function VoidCount({ locationId, sessionId }: { locationId: string; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!open) return <button className="btn danger small" style={{ justifySelf: "start" }} onClick={() => setOpen(true)}>Discard this count</button>;
  return (
    <div className="card stack">
      <p className="small">Discarding keeps the record for the audit trail, but the count no longer sets stock or counts for food cost.</p>
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="row">
        <button className="btn danger small" disabled={pending} onClick={() => start(async () => {
          const r = await voidCountAction(locationId, sessionId, reason);
          if (r && !r.ok) setErr(r.message);
        })}>Discard count</button>
        <button className="btn secondary small" onClick={() => setOpen(false)}>Keep</button>
      </div>
      {err && <p className="notice bad">{err}</p>}
    </div>
  );
}
