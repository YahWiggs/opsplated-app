"use client";
import { useActionState, useState } from "react";
import type { ActionResult } from "../actions";

export function NewCountForm({ action, today, hasBoundary, ingredients }: {
  action: (p: ActionResult, f: FormData) => Promise<ActionResult>;
  today: string;
  hasBoundary: boolean;
  ingredients: { id: string; name: string; storageArea: string | null }[];
}) {
  const [res, formAction, pending] = useActionState(action, null);
  const [type, setType] = useState(hasBoundary ? "full" : "opening");
  return (
    <form action={formAction} className="card stack">
      <div className="grid2">
        <label className="field">
          Type
          <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="opening">Opening count (first full count)</option>
            <option value="full">Full count (every item)</option>
            <option value="spot">Spot check (chosen items)</option>
          </select>
        </label>
        <label className="field">Stock at close of<input type="date" name="businessDate" defaultValue={today} max={today} required /></label>
      </div>
      {type === "spot" && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 700, fontSize: 14 }}>Items to check</legend>
          <div className="row" style={{ maxHeight: 220, overflow: "auto" }}>
            {ingredients.map((i) => <label key={i.id} className="check"><input type="checkbox" name="ingredientIds" value={i.id} /> {i.name}</label>)}
          </div>
          <span className="small muted">Spot checks update the counted items only. They never count as a full inventory for food cost.</span>
        </fieldset>
      )}
      {type !== "spot" && <span className="small muted">Food cost is calculated between two complete full counts. Leave nothing blank: enter 0 for items you are out of.</span>}
      {res && !res.ok && <p className="notice bad" role="alert">{res.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>Start count</button>
    </form>
  );
}
