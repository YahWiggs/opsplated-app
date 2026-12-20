"use client";
import { useState } from "react";
import { prepNeeded } from "@/domain/ops";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const n = (v: string | null) => (v === null ? "" : String(Number(v)));

export interface ChartRow {
  id: string;
  name: string;
  unit: string;
  station: string | null;
  shelfLifeDays: number | null;
  par: string;
  onHand: string | null;
  prepped: string | null;
  done: boolean;
  initials: string | null;
}

function Row({ r, readOnly }: { r: ChartRow; readOnly: boolean }) {
  const [onHand, setOnHand] = useState(n(r.onHand));
  const [done, setDone] = useState(r.done);
  const valid = onHand.trim() !== "" && !Number.isNaN(Number(onHand));
  const need = prepNeeded(r.par, valid ? onHand : null);
  return (
    <tr className={done ? undefined : need.gt(0) ? "flag-warn" : undefined}>
      <td>
        <strong style={done ? { textDecoration: "line-through" } : undefined}>{r.name}</strong>
        {r.shelfLifeDays !== null && <div className="small muted">Good for {r.shelfLifeDays} day{r.shelfLifeDays === 1 ? "" : "s"}</div>}
        <input type="hidden" name="prepItemId" value={r.id} />
      </td>
      <td className="num">{Number(r.par)} {r.unit}</td>
      <td style={{ width: 110 }}><input className="cell num" name="onHand" inputMode="decimal" value={onHand} onChange={(e) => setOnHand(e.target.value)} aria-label={`${r.name} on hand`} disabled={readOnly} /></td>
      <td className="num"><strong>{Number(need.toFixed(2))}</strong> {r.unit}</td>
      <td style={{ width: 110 }}><input className="cell num" name="prepped" inputMode="decimal" defaultValue={n(r.prepped)} aria-label={`${r.name} prepped`} placeholder={need.toFixed(2).replace(/\.?0+$/, "")} disabled={readOnly} /></td>
      <td>
        <label className="check"><input type="checkbox" name="done" value={r.id} checked={done} onChange={(e) => setDone(e.target.checked)} disabled={readOnly} /> Done</label>
        {r.done && r.initials && <span className="small muted">{r.initials}</span>}
      </td>
    </tr>
  );
}

export function PrepChartForm({ action, rows, readOnly }: { action: Action; rows: ChartRow[]; readOnly: boolean }) {
  const stations = [...new Set(rows.map((r) => r.station ?? ""))];
  const table = (
    <div className="tablewrap">
      <table>
        <thead><tr><th>Item</th><th className="num">Par</th><th className="num">On hand</th><th className="num">To prep</th><th className="num">Prepped</th><th>Done</th></tr></thead>
        {stations.map((s) => (
          <tbody key={s}>
            {stations.length > 1 && <tr><th colSpan={6} style={{ position: "static" }}>{s || "No station"}</th></tr>}
            {rows.filter((r) => (r.station ?? "") === s).map((r) => <Row key={r.id} r={r} readOnly={readOnly} />)}
          </tbody>
        ))}
      </table>
    </div>
  );
  if (readOnly) return table;
  return (
    <ActionForm action={action} submitLabel="Save prep chart" className="stack">
      {table}
      <label className="field" style={{ maxWidth: 160 }}>Your initials<input name="initials" maxLength={8} autoComplete="off" /></label>
    </ActionForm>
  );
}

export interface PrepItemValues {
  name: string;
  unit: string;
  station: string | null;
  shelfLifeDays: number | null;
  pars: string[];
  active: boolean;
}

export function PrepItemForm({ action, initial, stations }: { action: Action; initial?: PrepItemValues; stations: string[] }) {
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add prep item"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Item<input name="name" defaultValue={initial?.name} placeholder="Diced onions" required /></label>
        <label className="field">Unit<input name="unit" defaultValue={initial?.unit} placeholder="qt, pan, each…" required /></label>
        <label className="field">Station<input name="station" list="prep-stations" defaultValue={initial?.station ?? ""} placeholder="Optional" /></label>
        <datalist id="prep-stations">{stations.map((s) => <option key={s} value={s} />)}</datalist>
        <label className="field">Shelf life (days)<input name="shelfLifeDays" inputMode="numeric" defaultValue={initial?.shelfLifeDays ?? ""} placeholder="Optional" /></label>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>Par by day <span className="muted" style={{ fontWeight: 400 }}>(a blank day copies the day before, so Sunday alone sets every day)</span></legend>
        <div className="row" style={{ gap: 6 }}>
          {DAY.map((d, i) => (
            <label key={d} className="field" style={{ width: 70 }}>{d}<input className="cell num" name="par" inputMode="decimal" defaultValue={initial ? n(initial.pars[i]) : ""} required={i === 0} /></label>
          ))}
        </div>
      </fieldset>
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (shown on the chart)</label>}
    </ActionForm>
  );
}
