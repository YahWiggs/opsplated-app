"use client";
import { useMemo, useState, useTransition } from "react";
import { splitTips, SplitMethod } from "@/domain/labor/tips";
import { parseAmount } from "@/domain/money";
import { usd } from "@/lib/format";
import { createTipPoolAction } from "../../labor/actions";

interface StaffRow { id: string; name: string; jobTitle: string | null; hours: string | null }

export function TipPoolForm(props: {
  locationId: string;
  kind: "in_store" | "catering";
  startDate: string;
  endDate: string;
  staff: StaffRow[];
  salesTips: string | null;
  tipsNote: string | null;
  hoursNote: string | null;
}) {
  const { kind, staff } = props;
  const anyHours = staff.some((s) => s.hours && Number(s.hours) > 0);
  const [total, setTotal] = useState(props.salesTips ? Number(props.salesTips).toFixed(2) : "");
  const [method, setMethod] = useState<SplitMethod>(kind === "catering" ? "even" : anyHours ? "hours" : "even");
  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [rows, setRows] = useState(() =>
    Object.fromEntries(
      staff.map((s) => [s.id, { on: kind === "in_store" && (!anyHours || Number(s.hours ?? 0) > 0), hours: s.hours ? String(Number(Number(s.hours).toFixed(2))) : "", amount: "" }]),
    ),
  );
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  const chosen = staff.filter((s) => rows[s.id]?.on);
  // Preview with the same rounding the server uses. The server recalculates on save.
  const preview = useMemo(() => {
    const t = parseAmount(total);
    if (t === null || !chosen.length) return { shares: null as Map<string, string> | null, error: null as string | null };
    try {
      const r = splitTips(t, method, chosen.map((s) => ({ staffId: s.id, hours: parseAmount(rows[s.id].hours) ?? 0, amount: parseAmount(rows[s.id].amount) ?? 0 })));
      return { shares: new Map(r.map((x) => [x.staffId, x.amount.toFixed(2)])), error: null };
    } catch (e) {
      return { shares: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [total, method, chosen, rows]);

  function set(id: string, patch: Partial<(typeof rows)[string]>) {
    setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  }

  function save() {
    setMsg(null);
    start(async () => {
      const r = await createTipPoolAction(props.locationId, {
        kind,
        startDate: props.startDate,
        endDate: props.endDate,
        label,
        notes,
        totalTips: total,
        method,
        people: chosen.map((s) => ({ staffId: s.id, hours: rows[s.id].hours || null, amount: method === "custom" ? rows[s.id].amount || "0" : null })),
      });
      if (r && !r.ok) setMsg(r.message);
    });
  }

  if (!staff.length) {
    return <div className="notice warn">There is nobody on the staff list yet. Approve a labor file, or add people at the bottom of the Tips page.</div>;
  }

  return (
    <div className="stack">
      <div className="card stack">
        <div className="grid2">
          {kind === "catering" && (
            <label className="field">Catering order (customer or order number)<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required /></label>
          )}
          <label className="field">
            {kind === "catering" ? "Tip on this order" : "Tips to split"}
            <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="0.00" required />
            {props.salesTips && (
              <span className="small muted">
                Sales for these dates show {usd(props.salesTips)} in tips{props.tipsNote ? ` (${props.tipsNote})` : ""}. Add cash tips if they are not in there.
              </span>
            )}
          </label>
          <label className="field">
            Split
            <select value={method} onChange={(e) => setMethod(e.target.value as SplitMethod)}>
              <option value="hours">By hours worked</option>
              <option value="even">Evenly</option>
              <option value="custom">Enter each amount</option>
            </select>
          </label>
          {kind === "in_store" && <label className="field">Note (optional)<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="e.g. card + cash jar" /></label>}
        </div>
      </div>

      <div className="tablewrap">
        <table>
          <thead><tr><th>{kind === "catering" ? "Worked this order" : "Share tips"}</th><th className="num">Hours</th>{method === "custom" && <th className="num">Amount</th>}<th className="num">Share</th></tr></thead>
          <tbody>
            {staff.map((s) => {
              const r = rows[s.id];
              return (
                <tr key={s.id}>
                  <td><label className="check"><input type="checkbox" checked={r.on} onChange={(e) => set(s.id, { on: e.target.checked })} /> {s.name}{s.jobTitle && <span className="muted small"> · {s.jobTitle}</span>}</label></td>
                  <td className="num"><input inputMode="decimal" value={r.hours} onChange={(e) => set(s.id, { hours: e.target.value })} disabled={!r.on} style={{ width: 80, textAlign: "right" }} aria-label={`${s.name} hours`} /></td>
                  {method === "custom" && <td className="num"><input inputMode="decimal" value={r.amount} onChange={(e) => set(s.id, { amount: e.target.value })} disabled={!r.on} style={{ width: 90, textAlign: "right" }} aria-label={`${s.name} amount`} /></td>}
                  <td className="num">{r.on && preview.shares ? <b>{usd(preview.shares.get(s.id))}</b> : <span className="muted">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {kind === "in_store" && anyHours && <p className="small muted">Hours come from approved labor for these dates{props.hoursNote ? ` (${props.hoursNote})` : ""}. Change them here if someone&apos;s hours should count differently.</p>}

      <label className="field">Notes (optional)<textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} /></label>
      {preview.error && <p className="notice warn">{preview.error}</p>}
      {msg && <p className="notice bad" role="alert">{msg}</p>}
      <button className="btn" style={{ justifySelf: "start" }} disabled={pending || !preview.shares} onClick={save}>{pending ? "Saving…" : `Save split for ${chosen.length} ${chosen.length === 1 ? "person" : "people"}`}</button>
    </div>
  );
}
