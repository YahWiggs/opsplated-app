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
  /** estimate: worked out from sales; par: the fixed par; saved: the amount saved that day. */
  parSource: "estimate" | "par" | "saved";
  /** How the amount was worked out, or why there is no estimate. */
  basis: string | null;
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
        {r.basis && <div className="small muted">{r.basis}</div>}
        <input type="hidden" name="prepItemId" value={r.id} />
      </td>
      <td className="num">
        {Number(Number(r.par).toFixed(2))} {r.unit}
        <div className="small muted">{r.parSource === "estimate" ? "estimate" : r.parSource === "par" ? "fixed par" : "saved"}</div>
      </td>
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
        <thead><tr><th>Item</th><th className="num">Need</th><th className="num">On hand</th><th className="num">To prep</th><th className="num">Prepped</th><th>Done</th></tr></thead>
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
  ingredientId?: string | null;
  recipeId?: string | null;
  menuItemId?: string | null;
  perUnitQuantity?: string | null;
  perUnitUnit?: string | null;
}

export interface SourceOption {
  value: string;
  label: string;
  unit: string;
}

export interface SourceOptions {
  ingredients: SourceOption[];
  recipes: SourceOption[];
  menuItems: SourceOption[];
}

export function sourceValue(v?: Pick<PrepItemValues, "ingredientId" | "recipeId" | "menuItemId">) {
  return v?.ingredientId ? `i:${v.ingredientId}` : v?.recipeId ? `r:${v.recipeId}` : v?.menuItemId ? `m:${v.menuItemId}` : "";
}

function SourceFields({ initial, options, unit }: { initial?: PrepItemValues; options: SourceOptions; unit: string }) {
  const [source, setSource] = useState(sourceValue(initial));
  const kind = source.slice(0, 1);
  const picked = [...options.ingredients, ...options.recipes, ...options.menuItems].find((o) => o.value === source);
  return (
    <div className="grid2">
      <label className="field">
        Estimate from sales of
        <select name="source" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Nothing (use the fixed pars)</option>
          {options.ingredients.length > 0 && <optgroup label="Ingredients (bread, meats, veggies…)">{options.ingredients.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
          {options.recipes.length > 0 && <optgroup label="Prep recipes">{options.recipes.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
          {options.menuItems.length > 0 && <optgroup label="Menu items sold as is (cookies, Cinnabons…)">{options.menuItems.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
        </select>
      </label>
      {source && (
        <div className="field">
          <span>One {unit.trim() || "prep unit"} holds</span>
          <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
            <input className="cell num" name="perUnitQuantity" inputMode="decimal" defaultValue={initial?.perUnitQuantity ? n(initial.perUnitQuantity) : ""} placeholder="1" style={{ width: 80 }} aria-label="Amount in one prep unit" />
            {kind === "m" ? (
              <span className="small">sold</span>
            ) : (
              <input name="perUnitUnit" defaultValue={initial?.perUnitUnit ?? ""} placeholder={kind === "i" ? picked?.unit || "lb, oz, each…" : "the recipe's yield unit"} style={{ width: 140 }} aria-label="Unit" />
            )}
          </div>
          <span className="small muted">{kind === "m" ? "e.g. a tray of 12 cookies is 12." : "e.g. 1 pan of turkey = 3 lb. Blank means 1 of this item's unit when it is a weight or volume (lb, qt), else 1 of the ingredient's or recipe's own unit."}</span>
        </div>
      )}
    </div>
  );
}

export function PrepItemForm({ action, initial, stations, options }: { action: Action; initial?: PrepItemValues; stations: string[]; options: SourceOptions }) {
  const [unit, setUnit] = useState(initial?.unit ?? "");
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add prep item"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Item<input name="name" defaultValue={initial?.name} placeholder="Diced onions" required /></label>
        <label className="field">Unit<input name="unit" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="qt, pan, each…" required /></label>
        <label className="field">Station<input name="station" list="prep-stations" defaultValue={initial?.station ?? ""} placeholder="Optional" /></label>
        <datalist id="prep-stations">{stations.map((s) => <option key={s} value={s} />)}</datalist>
        <label className="field">Shelf life (days)<input name="shelfLifeDays" inputMode="numeric" defaultValue={initial?.shelfLifeDays ?? ""} placeholder="Optional" /></label>
      </div>
      <SourceFields initial={initial} options={options} unit={unit} />
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>Fixed par by day <span className="muted" style={{ fontWeight: 400 }}>(used when there is no estimate; a blank day copies the day before, so Sunday alone sets every day)</span></legend>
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

export interface PrepSettingsValues {
  countAt: string;
  coverUntil: string;
  coverShare: number;
  cushionPct: number;
}

export function PrepSettingsForm({ action, initial }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; initial: PrepSettingsValues }) {
  return (
    <ActionForm action={action} submitLabel="Save estimate settings" className="card stack">
      <div className="grid2">
        <label className="field">
          When you count and prep
          <select name="countAt" defaultValue={initial.countAt}>
            <option value="open">Morning, before open</option>
            <option value="after_lunch">After lunch</option>
            <option value="close">At close</option>
          </select>
        </label>
        <label className="field">Prep has to last until (next day)<input type="time" name="coverUntil" defaultValue={initial.coverUntil} required /></label>
        <label className="field">Share of a day&apos;s sales done by then (%)<input className="num" name="coverShare" inputMode="numeric" defaultValue={initial.coverShare} required /></label>
        <label className="field">Extra cushion (%)<input className="num" name="cushionPct" inputMode="numeric" defaultValue={initial.cushionPct} required /></label>
      </div>
      <p className="small muted">Morning covers all of today plus tomorrow until the cover time. After lunch covers the rest of today plus tomorrow until then. At close covers only tomorrow until then.</p>
    </ActionForm>
  );
}
