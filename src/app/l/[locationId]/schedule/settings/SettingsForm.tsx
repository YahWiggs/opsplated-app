"use client";
import Link from "next/link";
import { useState } from "react";
import type { ScheduleResult } from "../actions";
import { ActionForm } from "../../kitchen/ui";

interface Values {
  positions: { name: string; color: string }[];
  presets: { label: string; start: string; end: string; breakMinutes: number; position: string | null }[];
  laborTargetPct: string;
  overtimeAfter: string;
  dayStart: string;
  dayEnd: string;
  swapNeedsApproval: boolean;
  requireLogin: boolean;
}

const PALETTE = ["#2f6fd6", "#d9822b", "#2f9e5b", "#8a5cd6", "#5b7083", "#c23b6b", "#16233f", "#0f8b8d", "#b8860b"];

export function SettingsForm({ action, values, noLogin, employeesHref }: {
  action: (p: ScheduleResult, f: FormData) => Promise<ScheduleResult>;
  values: Values;
  /** Active employees who aren't linked to a login. */
  noLogin: string[];
  employeesHref: string;
}) {
  const [positions, setPositions] = useState(values.positions);
  const [presets, setPresets] = useState(values.presets.map((p) => ({ ...p, breakMinutes: String(p.breakMinutes), position: p.position ?? "" })));
  return (
    <ActionForm action={action} submitLabel="Save setup">
      <h2>Positions</h2>
      <p className="small muted">Shifts are colored by position. The board lists people by their main position in this order.</p>
      <div className="stack" style={{ gap: 8 }}>
        {positions.map((p, i) => (
          <div key={i} className="row" style={{ gap: 8 }}>
            <input type="color" name="posColor" value={p.color} onChange={(e) => setPositions(positions.map((x, k) => (k === i ? { ...x, color: e.target.value } : x)))} aria-label={`Color for ${p.name || "position"}`} style={{ width: 52, padding: 2 }} />
            <input name="posName" value={p.name} onChange={(e) => setPositions(positions.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} aria-label="Position name" style={{ maxWidth: 260 }} />
            <button type="button" className="btn small secondary" disabled={i === 0} onClick={() => { const n = [...positions]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setPositions(n); }} aria-label="Move up">↑</button>
            <button type="button" className="btn small secondary" onClick={() => setPositions(positions.filter((_, k) => k !== i))}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="btn small secondary" onClick={() => setPositions([...positions, { name: "", color: PALETTE[positions.length % PALETTE.length] }])}>+ Add position</button></div>
      </div>

      <h2>Quick shifts</h2>
      <p className="small muted">One-click times when adding a shift.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Name</th><th>Start</th><th>End</th><th>Break (min)</th><th>Position</th><th /></tr></thead>
          <tbody>
            {presets.map((p, i) => {
              const set = (k: keyof typeof p) => (e: { target: { value: string } }) => setPresets(presets.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)));
              return (
                <tr key={i}>
                  <td><input name="presetLabel" value={p.label} onChange={set("label")} aria-label="Quick shift name" /></td>
                  <td><input type="time" name="presetStart" value={p.start} onChange={set("start")} aria-label="Start" /></td>
                  <td><input type="time" name="presetEnd" value={p.end} onChange={set("end")} aria-label="End" /></td>
                  <td><input name="presetBreak" inputMode="numeric" value={p.breakMinutes} onChange={set("breakMinutes")} aria-label="Break minutes" style={{ maxWidth: 90 }} /></td>
                  <td>
                    <select name="presetPosition" value={p.position} onChange={set("position")} aria-label="Position">
                      <option value="">Any</option>
                      {positions.filter((x) => x.name.trim()).map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
                    </select>
                  </td>
                  <td><button type="button" className="btn small secondary" onClick={() => setPresets(presets.filter((_, j) => j !== i))}>Remove</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div><button type="button" className="btn small secondary" onClick={() => setPresets([...presets, { label: "", start: "10:00", end: "16:00", breakMinutes: "0", position: "" }])}>+ Add quick shift</button></div>

      <h2>Labor</h2>
      <div className="grid2">
        <label className="field">Labor target (% of sales)<input name="laborTargetPct" inputMode="decimal" defaultValue={values.laborTargetPct} placeholder="e.g. 25" /></label>
        <label className="field">Overtime after (hours / week)<input name="overtimeAfter" inputMode="decimal" defaultValue={values.overtimeAfter} /></label>
        <label className="field">Day view starts<input type="time" name="dayStart" defaultValue={values.dayStart} /></label>
        <label className="field">Day view ends<input type="time" name="dayEnd" defaultValue={values.dayEnd} /></label>
      </div>

      <h2>Who can be scheduled</h2>
      <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-label="Who can be scheduled">
        <label className="check"><input type="radio" name="requireLogin" value="yes" defaultChecked={values.requireLogin} /> Only employees linked to a team login</label>
        <label className="check"><input type="radio" name="requireLogin" value="no" defaultChecked={!values.requireLogin} /> Anyone</label>
      </div>
      <p className="small muted">Shifts already on the schedule stay where they are.</p>
      {noLogin.length > 0 && <p className="small">Not linked to a login: {noLogin.join(", ")}. <Link href={employeesHref}>Link them on Employees</Link></p>}

      <h2>Shift swaps</h2>
      <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-label="Who approves shift swaps">
        <label className="check"><input type="radio" name="swapNeedsApproval" value="yes" defaultChecked={values.swapNeedsApproval} /> A manager approves every swap and open-shift pick-up</label>
        <label className="check"><input type="radio" name="swapNeedsApproval" value="no" defaultChecked={!values.swapNeedsApproval} /> No approval needed once both people agree</label>
      </div>
      <p className="small muted">With approval off, a manager is still asked when a swap would cause overtime, a double booking or another problem, when nobody is covering the shift, or when the person covering has no login to say yes with.</p>
    </ActionForm>
  );
}
