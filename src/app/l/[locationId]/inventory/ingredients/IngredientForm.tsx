"use client";
import { useActionState, useState } from "react";
import type { ActionResult } from "../actions";

const CATS = ["food", "beverage", "packaging", "cleaning", "equipment", "other"];
const DISPLAY: Record<string, string[]> = { g: ["lb", "oz", "kg", "g"], ml: ["gal", "qt", "l", "fl oz", "cup", "ml"], each: ["each", "dz"] };
const BASE_LABEL: Record<string, string> = { g: "Weight (stored in grams)", ml: "Volume (stored in ml)", each: "Count (each)" };

export interface IngredientValues {
  name: string;
  category: string;
  baseUnit: string;
  displayUnit: string | null;
  densityGPerMl: string | null;
  eachWeightG: string | null;
  storageArea: string | null;
  active: boolean;
  customUnits: Record<string, string>;
}

export function IngredientForm({
  action,
  initial,
  areas,
  baseLocked,
  submitLabel,
}: {
  action: (p: ActionResult, f: FormData) => Promise<ActionResult>;
  initial?: IngredientValues;
  areas: string[];
  baseLocked?: boolean;
  submitLabel: string;
}) {
  const [res, formAction, pending] = useActionState(action, null);
  const [base, setBase] = useState(initial?.baseUnit ?? "g");
  const [custom, setCustom] = useState<[string, string][]>(() => {
    const e = Object.entries(initial?.customUnits ?? {});
    return e.length ? e : [["", ""]];
  });
  return (
    <form action={formAction} className="card stack" key={initial ? "edit" : res?.ok ? res.message : "new"}>
      <div className="grid2">
        <label className="field">Name<input name="name" defaultValue={initial?.name} required maxLength={120} /></label>
        <label className="field">Category<select name="category" defaultValue={initial?.category ?? "food"}>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <label className="field">
          Measured by
          <select name="baseUnit" value={base} onChange={(e) => setBase(e.target.value)} disabled={baseLocked}>
            {Object.entries(BASE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {baseLocked && <input type="hidden" name="baseUnit" value={base} />}
        </label>
        <label className="field">Show amounts in<select name="displayUnit" defaultValue={initial?.displayUnit ?? DISPLAY[base][0]} key={base}>{DISPLAY[base].map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
        <label className="field">Storage area<input name="storageArea" list="areas" defaultValue={initial?.storageArea ?? ""} placeholder="Walk-in, Dry storage…" /></label>
        <datalist id="areas">{areas.map((a) => <option key={a} value={a} />)}</datalist>
        {base !== "each" && (
          <label className="field">Density, g per ml <span className="small muted">(only to convert weight ↔ volume)</span><input name="densityGPerMl" inputMode="decimal" defaultValue={initial?.densityGPerMl ?? ""} /></label>
        )}
        <label className="field">Weight of one each, in grams <span className="small muted">(only to convert count ↔ weight)</span><input name="eachWeightG" inputMode="decimal" defaultValue={initial?.eachWeightG ?? ""} /></label>
      </div>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 700, fontSize: 14 }}>Custom units <span className="small muted">(e.g. bunch = 150 {base}, #10 can = 3000 {base})</span></legend>
        {custom.map(([n, v], i) => (
          <div className="row" key={i}>
            <input name="customName" aria-label="Unit name" placeholder="Unit name" defaultValue={n} style={{ maxWidth: 160 }} />
            <span>=</span>
            <input name="customSize" aria-label={`Size in ${base}`} placeholder={`amount in ${base}`} inputMode="decimal" defaultValue={v} style={{ maxWidth: 140 }} />
            <span className="small muted">{base}</span>
          </div>
        ))}
        <button type="button" className="btn secondary small" style={{ justifySelf: "start" }} onClick={() => setCustom([...custom, ["", ""]])}>Add a unit</button>
      </fieldset>
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (shown on count sheets)</label>}
      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{submitLabel}</button>
    </form>
  );
}
