"use client";
import { useState, useTransition } from "react";
import type { KitchenResult } from "../actions";
import { REQUEST_KIND_LABEL } from "../labels";
import { ActionForm } from "../ui";

export function RequestForm({ action, names, defaultName }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; names: string[]; defaultName: string }) {
  const [kind, setKind] = useState("time_off");
  return (
    <ActionForm action={action} submitLabel="Send request" resetOnSuccess>
      <div className="grid2">
        <label className="field">Employee<input name="employeeName" list="req-names" defaultValue={defaultName} required autoComplete="off" /></label>
        <datalist id="req-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
        <label className="field">Type
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(REQUEST_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field">{kind === "time_off" ? "First day off" : "Date (optional)"}<input type="date" name="startDate" required={kind === "time_off"} /></label>
        <label className="field">{kind === "time_off" ? "Last day off" : "Until (optional)"}<input type="date" name="endDate" /></label>
      </div>
      <label className="field">Details<textarea name="details" rows={2} required={kind !== "time_off"} placeholder={kind === "shift_swap" ? "Which shift, and who is covering?" : "Anything the manager should know"} /></label>
    </ActionForm>
  );
}

export function DecideButtons({ decide }: { decide: (d: "approved" | "denied", note: string) => Promise<KitchenResult> }) {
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
      <button type="button" className="btn small" disabled={pending} onClick={() => go("approved")}>Approve</button>
      <button type="button" className="btn small danger" disabled={pending} onClick={() => go("denied")}>Deny</button>
      {err && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{err}</span>}
    </div>
  );
}
