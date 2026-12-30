"use client";
import { useState, useTransition } from "react";
import { updateRecipeBookAction } from "./actions";

export function RenameBook({ locationId, bookId, name, notes }: { locationId: string; bookId: string; name: string; notes: string }) {
  const [n, setN] = useState(name);
  const [t, setT] = useState(notes);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <details className="card">
      <summary className="small">Rename this book or add a note</summary>
      <div className="stack" style={{ marginTop: 8 }}>
        <label className="field">Name<input value={n} onChange={(e) => setN(e.target.value)} maxLength={120} /></label>
        <label className="field">Note<input value={t} onChange={(e) => setT(e.target.value)} placeholder="What changed, e.g. new bread spec" /></label>
        <div>
          <button className="btn small" disabled={pending} onClick={() => start(async () => {
            const r = await updateRecipeBookAction(locationId, bookId, { name: n, notes: t });
            if (r) setMsg({ ok: r.ok, text: r.ok ? (r.message ?? "Saved.") : r.message });
          })}>Save</button>
        </div>
        {msg && <p className={`notice ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</p>}
      </div>
    </details>
  );
}
