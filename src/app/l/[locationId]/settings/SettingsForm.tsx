"use client";
import { startTransition, useActionState } from "react";
import { effectiveCutoff } from "@/domain/calendar";
import type { ClosureSettings } from "@/domain/closures";
import { EMAIL_ALERTS, MAX_ALERT_EMAILS_PER_DAY, MAX_ALERT_PEOPLE } from "@/domain/emailAlerts";
import { saveSettingsAction } from "./actions";
import { ClosuresFields } from "./ClosuresFields";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const CATS = ["food", "beverage", "packaging", "cleaning", "equipment", "other"];

interface Loc extends ClosureSettings { name: string; timezone: string; weekStart: number; businessDayCutoff: string; foodTargetPercent: string | null; laborTargetPercent?: string | null; cogsCategories: string[]; feeAllocation: string; reconcileTolerance: string; noOvertimeRate: boolean; payrollTaxPercent: string; emailAlerts: string[]; emailAlertUsers: string[] }
/** Null for someone who can change settings but doesn't run the kitchen. */
type Kitchen = { cushionPct: number; people: { userId: string; name: string; email: string }[]; emailOn: boolean } | null;

export function SettingsForm({ locationId, loc, kitchen, today }: { locationId: string; loc: Loc; kitchen: Kitchen; today: string }) {
  const [msg, action, pending] = useActionState(saveSettingsAction.bind(null, locationId), null);
  return (
    <form
      className="card stack"
      style={{ gap: 22 }}
      // Submitted by hand because a form action clears what was typed when a save is refused.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <div className="grid2">
        <label className="field">Location name<input name="name" defaultValue={loc.name} required /></label>
        <label className="field">Time zone<input name="timezone" defaultValue={loc.timezone} required /></label>
        <label className="field">Week starts on<select name="weekStart" defaultValue={loc.weekStart}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>
        <label className="field">Business day ends at<input type="time" name="businessDayCutoff" defaultValue={effectiveCutoff(loc.businessDayCutoff)} max="11:59" required /><span className="small muted">Not your closing time. Work done after midnight but before this time counts toward the day before. 4:00 AM suits most stores.</span></label>
        <label className="field">Food cost target %<input name="foodTargetPercent" inputMode="decimal" defaultValue={loc.foodTargetPercent ? String(Number(loc.foodTargetPercent)) : ""} /></label>
        <label className="field">Labor cost target %<input name="laborTargetPercent" inputMode="decimal" defaultValue={loc.laborTargetPercent ? String(Number(loc.laborTargetPercent)) : ""} /></label>
        <label className="field">Payroll tax %<input name="payrollTaxPercent" inputMode="decimal" defaultValue={String(Number(loc.payrollTaxPercent))} /></label>
        {kitchen && <label className="field">Prep cushion %<input name="prepCushionPct" inputMode="numeric" defaultValue={kitchen.cushionPct} required /></label>}
        <label className="field">Invoice rounding ($)<input name="reconcileTolerance" inputMode="decimal" defaultValue={String(Number(loc.reconcileTolerance))} /></label>
      </div>
      <span className="small muted">
        Payroll tax is added on top of wages in labor cost, on the schedule and in labor files. Files that already list employer taxes keep their own amount.
        {kitchen && " Prep cushion is the extra added to every prep estimate."}
      </span>
      <ClosuresFields initial={loc} weekStart={loc.weekStart} today={today} />
      <fieldset className="stack plain">
        <legend>Count these purchase categories in food cost</legend>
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
      <fieldset className="stack plain">
        <legend>Overtime</legend>
        <label className="check"><input key={String(loc.noOvertimeRate)} type="checkbox" name="noOvertimeRate" defaultChecked={loc.noOvertimeRate} /> No overtime rate</label>
        <span className="small muted">Overtime hours cost the regular hourly rate instead of 1.5×. Saving this updates the schedule and all labor already imported. Turn it off to bring overtime pay back.</span>
      </fieldset>
      {kitchen && (
        <fieldset className="stack plain">
          <legend>Email alerts</legend>
          <input type="hidden" name="emailAlertsShown" value="1" />
          {!kitchen.emailOn && <p className="notice info">Email isn&apos;t set up on this site yet, so no alerts will be sent.</p>}
          {EMAIL_ALERTS.map((a) => <label key={a.key} className="check"><input type="checkbox" name="emailAlerts" value={a.key} defaultChecked={loc.emailAlerts.includes(a.key)} /> {a.label}</label>)}
          <strong className="small">Send to (up to {MAX_ALERT_PEOPLE})</strong>
          {kitchen.people.map((p) => <label key={p.userId} className="check"><input type="checkbox" name="emailAlertUsers" value={p.userId} defaultChecked={loc.emailAlertUsers.includes(p.userId)} /> <span>{p.name} <span className="small muted">{p.email}</span></span></label>)}
          <span className="small muted">Each alert is sent once, at most {MAX_ALERT_EMAILS_PER_DAY} emails a day per person. Labor alerts only go to people who can see labor cost.</span>
        </fieldset>
      )}
      {msg && <p className={`notice ${msg === "Saved." ? "ok" : "bad"}`} role="status">{msg}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>Save settings</button>
    </form>
  );
}
