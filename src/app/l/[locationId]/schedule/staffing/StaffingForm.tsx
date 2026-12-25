"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { readStaffingFromWeekAction, saveStaffingNeedsAction, type ScheduleResult } from "../actions";
import { weekLabel } from "../labels";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface Need {
  position: string;
  start: string;
  end: string;
  breakMinutes: number;
  counts: number[];
}

interface Row {
  id: number;
  position: string;
  start: string;
  end: string;
  breakMinutes: string;
  counts: string[];
}

let nextId = 1;
const toRow = (n: Need): Row => ({ id: nextId++, position: n.position, start: n.start, end: n.end, breakMinutes: String(n.breakMinutes), counts: n.counts.map((c) => (c ? String(c) : "")) });

export function StaffingForm({
  locationId,
  needs,
  positions,
  presets,
  weeks,
  weekStartsOn,
}: {
  locationId: string;
  needs: Need[];
  positions: { name: string; color: string }[];
  presets: { label: string; start: string; end: string; breakMinutes: number; position: string | null }[];
  weeks: { weekStart: string; shifts: number }[];
  weekStartsOn: number;
}) {
  const [rows, setRows] = useState<Row[]>(() => needs.map(toRow));
  const [saved, setSaved] = useState(true);
  const [week, setWeek] = useState(weeks[0]?.weekStart ?? "");
  const [res, setRes] = useState<ScheduleResult>(null);
  const [pending, start] = useTransition();
  const order = Array.from({ length: 7 }, (_, i) => (weekStartsOn + i) % 7);

  const change = (next: Row[]) => {
    setRows(next);
    setSaved(false);
    setRes(null);
  };
  const set = (id: number, patch: Partial<Row>) => change(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const add = (p?: (typeof presets)[number]) =>
    change([...rows, { id: nextId++, position: p?.position ?? rows.at(-1)?.position ?? positions[0]?.name ?? "", start: p?.start ?? "10:00", end: p?.end ?? "16:00", breakMinutes: String(p?.breakMinutes ?? 0), counts: Array(7).fill("1") }]);
  const total = (d: number) => rows.reduce((t, r) => t + (Number(r.counts[d]) || 0), 0);

  const read = () =>
    start(async () => {
      const r = await readStaffingFromWeekAction(locationId, week);
      setRes(r);
      if (r?.ok && r.needs) {
        setRows(r.needs.map(toRow));
        setSaved(false);
      }
    });
  const save = () =>
    start(async () => {
      const r = await saveStaffingNeedsAction(locationId, rows.map(({ position, start, end, breakMinutes, counts }) => ({ position, start, end, breakMinutes, counts })));
      setRes(r);
      if (r?.ok) setSaved(true);
    });

  return (
    <div className="card stack">
      {weeks.length > 0 && (
        <div className="row" style={{ gap: 8 }}>
          <label className="field">Count it up from a week you&apos;ve already made
            <select value={week} onChange={(e) => setWeek(e.target.value)}>
              {weeks.map((w) => <option key={w.weekStart} value={w.weekStart}>{weekLabel(w.weekStart)} ({w.shifts} shifts)</option>)}
            </select>
          </label>
          <button type="button" className="btn small secondary" style={{ alignSelf: "end" }} disabled={pending} onClick={read}>{rows.length ? "Replace the rows below" : "Fill in the rows"}</button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="muted">Nothing set yet. Add a row for each shift, such as Cashier 6:00 AM to 2:00 PM, and how many people you need each day.</p>
      ) : (
        <div className="tablewrap">
          <table className="staffing">
            <thead>
              <tr><th>Position</th><th>Start</th><th>End</th><th>Break (min)</th>{order.map((d) => <th key={d} className="num">{DAYS[d]}</th>)}<th /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <select value={r.position} onChange={(e) => set(r.id, { position: e.target.value })} aria-label="Position">
                      {!positions.some((p) => p.name === r.position) && <option value={r.position}>{r.position || "Pick one"}</option>}
                      {positions.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                    </select>
                  </td>
                  <td><input type="time" value={r.start} onChange={(e) => set(r.id, { start: e.target.value })} aria-label="Start" /></td>
                  <td><input type="time" value={r.end} onChange={(e) => set(r.id, { end: e.target.value })} aria-label="End" /></td>
                  <td><input inputMode="numeric" value={r.breakMinutes} onChange={(e) => set(r.id, { breakMinutes: e.target.value })} aria-label="Break minutes" className="count" /></td>
                  {order.map((d) => (
                    <td key={d}>
                      <input inputMode="numeric" className="count" placeholder="0" value={r.counts[d]} onChange={(e) => set(r.id, { counts: r.counts.map((c, i) => (i === d ? e.target.value : c)) })} aria-label={`${r.position} needed ${DAYS[d]}`} />
                    </td>
                  ))}
                  <td><button type="button" className="btn small secondary" onClick={() => change(rows.filter((x) => x.id !== r.id))} aria-label={`Remove ${r.position} ${r.start}`} title="Remove">✕</button></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th colSpan={4}>Shifts per day</th>{order.map((d) => <td key={d} className="num"><b>{total(d)}</b></td>)}<td /></tr>
            </tfoot>
          </table>
        </div>
      )}

      <div className="row" style={{ gap: 6 }}>
        <span className="small muted">Add:</span>
        {presets.map((p, i) => <button key={i} type="button" className="btn small secondary" onClick={() => add(p)}>+ {p.label}</button>)}
        <button type="button" className="btn small secondary" onClick={() => add()}>+ Other times</button>
      </div>

      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      <div className="row">
        <button type="button" className="btn" disabled={pending || saved} onClick={save}>{pending ? "Working…" : "Save staffing needs"}</button>
        {saved && rows.length > 0 && <Link className="btn secondary" href={`/l/${locationId}/schedule`}>Go to the schedule</Link>}
        {!saved && <span className="small muted">Not saved yet</span>}
      </div>
    </div>
  );
}
