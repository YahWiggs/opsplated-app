"use client";
import { useActionState, useState } from "react";
import type { ActionResult } from "../actions";

interface Props {
  action: (p: ActionResult, f: FormData) => Promise<ActionResult>;
  ingredients: { id: string; name: string; baseUnit: string }[];
  current: { ingredientId: string | null; catchWeight: boolean; packQuantity: string | null; packUnit: string | null };
  suggestedPack: string | null;
}

export function MapProductForm({ action, ingredients, current, suggestedPack }: Props) {
  const [res, formAction, pending] = useActionState(action, null);
  const [cw, setCw] = useState(current.catchWeight);
  const [mode, setMode] = useState<"pack" | "amount">(current.packQuantity && !suggestedPack ? "amount" : "pack");
  return (
    <form action={formAction} className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ alignItems: "end" }}>
        <label className="field" style={{ minWidth: 200 }}>
          Ingredient
          <select name="ingredientId" defaultValue={current.ingredientId ?? ""}>
            <option value="">Not stocked (don&apos;t track)</option>
            {ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" name="catchWeight" checked={cw} onChange={(e) => setCw(e.target.checked)} /> Billed by weight (catch weight)</label>
      </div>
      {!cw && (
        <div className="row" style={{ alignItems: "end" }}>
          <label className="check"><input type="radio" checked={mode === "pack"} onChange={() => setMode("pack")} /> Pack size</label>
          <label className="check"><input type="radio" checked={mode === "amount"} onChange={() => setMode("amount")} /> Amount per case</label>
          {mode === "pack" ? (
            <label className="field">Vendor pack<input name="packSize" defaultValue={suggestedPack ?? ""} placeholder="2/6 LB" style={{ maxWidth: 140 }} /></label>
          ) : (
            <>
              <label className="field">Amount<input name="perPackQuantity" inputMode="decimal" defaultValue={current.packQuantity ? String(Number(current.packQuantity)) : ""} style={{ maxWidth: 100 }} /></label>
              <label className="field">Unit<input name="perPackUnit" defaultValue={current.packUnit ?? ""} placeholder="lb, each, gal…" style={{ maxWidth: 100 }} /></label>
            </>
          )}
        </div>
      )}
      {cw && <input type="hidden" name="perPackUnit" value="lb" />}
      <div className="row">
        <button className="btn small" disabled={pending}>Save link</button>
        {res && <span className={`small ${res.ok ? "" : "bad"}`} role="status" style={{ color: res.ok ? "var(--ok)" : "var(--bad)" }}>{res.message}</span>}
      </div>
    </form>
  );
}
