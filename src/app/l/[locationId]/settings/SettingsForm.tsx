"use client";
import { useActionState } from "react";
import { saveSettingsAction } from "./actions";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const CATS = ["food", "beverage", "packaging", "cleaning", "equipment", "other"];

interface Loc { name: string; timezone: string; weekStart: number; businessDayCutoff: string; foodTargetPercent: string | null; laborTargetPercent?: string | null; cogsCategories: string[]; feeAllocation: string; reconcileTolerance: string; noOvertimeRate: boolean }

export function SettingsForm({ locationId, loc }: { locationId: string; loc: Loc }) {
  const [msg, action, pending] = useActionState(saveSettingsAction.bind(null, locationId), null);
  return (
    <form action={action} className="card stack">
      <div className="grid2">
        <label className="field">Location name<input name="name" defaultValue={loc.name} required /></label>
        <label className="field">Time zone<input name="timezone" defaultValue={loc.timezone} required /></label>
        <label className="field">Week starts on<select name="weekStart" defaultValue={loc.weekStart}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>
        <label className="field">Business day ends at<input type="time" name="businessDayCutoff" defaultValue={loc.businessDayCutoff} /></label>
        <label className="field">Food cost target %<input name="foodTargetPercent" inputMode="decimal" defaultValue={loc.foodTargetPercent ? String(Number(loc.foodTargetPercent)) : ""} /></label>
        <label className="field">Labor cost target %<input name="laborTargetPercent" inputMode="decimal" defaultValue={loc.laborTargetPercent ? String(Number(loc.laborTargetPercent)) : ""} /></label>
        <label className="field">Invoice rounding tolerance ($)<input name="reconcileTolerance" inputMode="decimal" defaultValue={String(Number(loc.reconcileTolerance))} /></label>
      </div>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field" style={{ fontWeight: 700 }}>Count these purchase categories in food cost</legend>
        <div className="row">{CATS.map((c) => <label key={c} className="check" style={{ textTransform: "capitalize" }}><input type="checkbox" name="cogsCategories" value={c} defaultChecked={loc.cogsCategories.includes(c)} /> {c}</label>)}</div>
        <span className="small muted">Changing this changes past purchasing ratios too, because they are recalculated from the same approved invoices.</span>
      </fieldset>
      <label className="field">
        Invoice tax and delivery fees
        <select name="feeAllocation" defaultValue={loc.feeAllocation}>
          <option value="separate">Keep separate (category &quot;other&quot;)</option>
          <option value="proportional">Spread across the invoice&apos;s categories</option>
        </select>
        <span className="small muted">Applies to invoices approved from now on.</span>
      </label>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field" style={{ fontWeight: 700 }}>Overtime</legend>
        <label className="check"><input key={String(loc.noOvertimeRate)} type="checkbox" name="noOvertimeRate" defaultChecked={loc.noOvertimeRate} /> No overtime rate</label>
        <span className="small muted">Overtime hours cost the regular hourly rate instead of 1.5×. Saving this updates the schedule and all labor already imported. Turn it off to bring overtime pay back.</span>
      </fieldset>
      {msg && <p className={`notice ${msg === "Saved." ? "ok" : "bad"}`} role="status">{msg}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>Save settings</button>
    </form>
  );
}
