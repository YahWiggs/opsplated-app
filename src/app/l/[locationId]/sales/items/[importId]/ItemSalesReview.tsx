"use client";
import { useState, useTransition } from "react";
import { approveItemSalesAction, mapNameAction, rejectItemSalesAction } from "../actions";

export interface NameRow { alias: string; rawName: string; quantity: number; target: string | null; label: string | null }

export function NameMapper({ locationId, rows, options, canMap }: { locationId: string; rows: NameRow[]; options: { value: string; label: string }[]; canMap: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="tablewrap">
      <table>
        <thead><tr><th>POS name</th><th className="num">Qty</th><th>Counts as</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.alias}>
              <td>{r.rawName}</td>
              <td className="num">{r.quantity.toLocaleString("en-US")}</td>
              <td>
                {canMap ? (
                  <select
                    aria-label={`Map ${r.rawName}`}
                    defaultValue={r.target ?? ""}
                    disabled={pending}
                    onChange={(e) => e.target.value && start(async () => {
                      const res = await mapNameAction(locationId, r.rawName, e.target.value);
                      setErr(res && !res.ok ? res.message : null);
                    })}
                    style={{ borderColor: r.target ? undefined : "var(--warn)" }}
                  >
                    <option value="">Not linked</option>
                    {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (r.label ?? <span className="pill warn">Not linked</span>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {err && <p className="notice bad">{err}</p>}
    </div>
  );
}

export function ItemSalesActions({ locationId, id, version, overlaps }: { locationId: string; id: string; version: number; overlaps: string[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  return (
    <div className="card stack">
      {overlaps.length > 0 && (
        <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace the approved item sales for {overlaps.join(", ")}</label>
      )}
      <div className="row">
        <button className="btn" disabled={pending || (overlaps.length > 0 && !replace)} onClick={() => start(async () => {
          const r = await approveItemSalesAction(locationId, id, version, replace);
          if (r && !r.ok) setMsg(r.message);
        })}>Approve</button>
        <button className="btn secondary" disabled={pending} onClick={() => start(async () => {
          const r = await rejectItemSalesAction(locationId, id);
          if (r && !r.ok) setMsg(r.message);
        })}>Reject</button>
      </div>
      {msg && <p className="notice bad" role="alert">{msg}</p>}
    </div>
  );
}
