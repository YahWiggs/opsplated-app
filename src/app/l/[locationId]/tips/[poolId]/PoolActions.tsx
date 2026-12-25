"use client";
import { useState, useTransition } from "react";
import { deleteTipPoolAction, setTipPoolPaidAction } from "../../labor/actions";

export function PoolActions({ locationId, poolId, paid }: { locationId: string; poolId: string; paid: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const run = (fn: () => Promise<{ ok: boolean; message?: string } | null>) =>
    start(async () => {
      const r = await fn();
      if (r && !r.ok) setMsg(r.message ?? "Something went wrong.");
    });
  return (
    <div className="card stack">
      <div className="row">
        {paid ? (
          <button className="btn secondary" disabled={pending} onClick={() => run(() => setTipPoolPaidAction(locationId, poolId, false))}>Mark not paid</button>
        ) : (
          <>
            <button className="btn" disabled={pending} onClick={() => run(() => setTipPoolPaidAction(locationId, poolId, true))}>Mark paid out</button>
            {confirmDelete ? (
              <button className="btn secondary" disabled={pending} onClick={() => run(() => deleteTipPoolAction(locationId, poolId))}>Yes, delete this split</button>
            ) : (
              <button className="btn secondary" disabled={pending} onClick={() => setConfirmDelete(true)}>Delete</button>
            )}
          </>
        )}
      </div>
      {!paid && <p className="small muted">To fix a mistake, delete this split and enter it again.</p>}
      {msg && <p className="notice bad" role="alert">{msg}</p>}
    </div>
  );
}
