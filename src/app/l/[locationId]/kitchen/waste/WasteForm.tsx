"use client";
import { useState } from "react";
import type { KitchenResult } from "../actions";
import { REASON_LABEL } from "../labels";
import { ActionForm } from "../ui";

export function WasteForm({
  action,
  today,
  suggestions,
}: {
  action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
  today: string;
  suggestions: { item: string; unit: string }[];
}) {
  const [unit, setUnit] = useState("");
  return (
    <ActionForm action={action} submitLabel="Log waste" resetOnSuccess>
      <div className="grid2">
        <label className="field">Item
          <input
            name="item"
            list="waste-items"
            required
            autoComplete="off"
            onChange={(e) => {
              const s = suggestions.find((x) => x.item.toLowerCase() === e.target.value.toLowerCase());
              if (s) setUnit(s.unit);
            }}
          />
        </label>
        <datalist id="waste-items">{suggestions.map((s) => <option key={s.item} value={s.item} />)}</datalist>
        <label className="field">Quantity<input name="quantity" inputMode="decimal" required /></label>
        <label className="field">Unit<input name="unit" list="waste-units" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="lb, each, pan…" required /></label>
        <datalist id="waste-units">{["each", "lb", "oz", "pan", "portion", "qt", "gal", "case", "bag"].map((u) => <option key={u} value={u} />)}</datalist>
        <label className="field">Reason
          <select name="reason" defaultValue="expired">{Object.entries(REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">Cost ($, if known)<input name="estimatedCost" inputMode="decimal" /></label>
        <label className="field">Date<input type="date" name="businessDate" defaultValue={today} max={today} required /></label>
      </div>
      <label className="field">Notes<input name="notes" placeholder="Optional" /></label>
    </ActionForm>
  );
}
