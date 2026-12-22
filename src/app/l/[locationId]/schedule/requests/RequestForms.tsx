"use client";
import { useState, useTransition } from "react";
import type { ScheduleResult } from "../actions";
import { ActionForm } from "../../kitchen/ui";
import { REQUEST_KIND_LABEL } from "../labels";


export interface SwappableShift {
  id: string;
  employeeName: string;
  label: string;
}

export function RequestForm({
  action,
  names,
  defaultName,
  shifts,
}: {
  action: (p: ScheduleResult, f: FormData) => Promise<ScheduleResult>;
  names: string[];
  defaultName: string;
  shifts: SwappableShift[];
}) {
  const [kind, setKind] = useState("time_off");
  const [name, setName] = useState(defaultName);
  const [allDay, setAllDay] = useState(true);
  const mine = shifts.filter((s) => s.employeeName.toLowerCase() === name.trim().toLowerCase());
  return (
    <ActionForm action={action} submitLabel="Send request" resetOnSuccess>
      <div className="grid2">
        <label className="field">Employee<input name="employeeName" list="req-names" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" /></label>
        <datalist id="req-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
        <label className="field">Type
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(REQUEST_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      {kind === "time_off" && (
        <>
          <div className="row" role="radiogroup" aria-label="How long">
            <label className="check"><input type="radio" name="allDay" value="yes" checked={allDay} onChange={() => setAllDay(true)} /> Whole day(s)</label>
            <label className="check"><input type="radio" name="allDay" value="no" checked={!allDay} onChange={() => setAllDay(false)} /> Part of a day</label>
          </div>
          <div className="grid2">
            <label className="field">{allDay ? "First day off" : "Day"}<input type="date" name="startDate" required /></label>
            {allDay ? (
              <label className="field">Last day off <span className="muted small">(blank = one day)</span><input type="date" name="endDate" /></label>
            ) : (
              <>
                <label className="field">From<input type="time" name="fromTime" required /></label>
                <label className="field">To<input type="time" name="toTime" required /></label>
              </>
            )}
          </div>
        </>
      )}
      {kind === "shift_swap" && (
        <div className="grid2">
          <label className="field">Which shift
            <select name="shiftId" required={mine.length > 0} defaultValue="">
              <option value="" disabled>{mine.length ? "Pick a shift" : "No upcoming shifts for this name"}</option>
              {mine.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          <label className="field">Who takes it <span className="muted small">(blank = post as open shift)</span><input name="coverName" list="req-names" autoComplete="off" /></label>
        </div>
      )}
      {(kind === "availability" || kind === "other") && (
        <div className="grid2">
          <label className="field">Starting <span className="muted small">(optional)</span><input type="date" name="startDate" /></label>
        </div>
      )}
      <label className="field">{kind === "time_off" ? "Reason" : "Details"}
        <textarea name="details" rows={2} required={kind === "availability" || kind === "other"} placeholder={kind === "time_off" ? "Optional: vacation, appointment, school…" : kind === "shift_swap" ? "Optional: anything the manager should know" : "What's changing?"} />
      </label>
    </ActionForm>
  );
}

export function DecideButtons({ decide, approveLabel = "Approve" }: { decide: (d: "approved" | "denied", note: string) => Promise<ScheduleResult>; approveLabel?: string }) {
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const go = (d: "approved" | "denied") =>
    start(async () => {
      const r = await decide(d, note);
      if (r && !r.ok) setErr(r.message);
    });
  return (
    <div className="row" style={{ gap: 6, flex: 1 }}>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to employee (optional)" aria-label="Note to employee" style={{ maxWidth: 280 }} />
      <button type="button" className="btn small" disabled={pending} onClick={() => go("approved")}>{approveLabel}</button>
      <button type="button" className="btn small danger" disabled={pending} onClick={() => go("denied")}>Deny</button>
      {err && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{err}</span>}
    </div>
  );
}
