"use client";
import { useState } from "react";
import { ActionForm } from "../../kitchen/ui";
import type { ScheduleResult } from "../actions";

export interface SwapShift {
  id: string;
  employeeName: string;
  date: string;
  /** "Tue 12/23 · 6a–2p · Cashier" */
  label: string;
  time: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function SwapForm({ action, shifts, team, covers, me, manage, needsApproval, initialShift }: {
  action: (p: ScheduleResult, f: FormData) => Promise<ScheduleResult>;
  shifts: SwapShift[];
  team: string[];
  /** Who can be given a shift. */
  covers: string[];
  /** The signed-in person's roster name, or "" when their login isn't on the schedule. */
  me: string;
  manage: boolean;
  needsApproval: boolean;
  initialShift?: string;
}) {
  const first = shifts.find((s) => s.id === initialShift);
  const [name, setName] = useState(first && (manage || same(first.employeeName, me)) ? first.employeeName : me);
  const [shiftId, setShiftId] = useState(first?.id ?? "");
  const [mode, setMode] = useState("cover");
  const [cover, setCover] = useState("");
  const [tradeId, setTradeId] = useState("");
  const fixed = !manage && me !== "";
  const mine = shifts.filter((s) => same(s.employeeName, name));
  const shift = mine.find((s) => s.id === shiftId);
  const others = covers.filter((n) => !same(n, name));
  const theirs = shifts.filter((s) => cover && same(s.employeeName, cover));
  const trade = theirs.find((s) => s.id === tradeId);
  const working = (n: string) => {
    const at = shift ? shifts.filter((s) => same(s.employeeName, n) && s.date === shift.date) : [];
    return at.length ? ` (works ${at.map((s) => s.time).join(", ")} that day)` : "";
  };
  const next = manage
    ? "The schedule changes right away."
    : mode === "open"
      ? "It stays your shift until a manager approves this."
      : needsApproval
        ? "They say yes in the app, then a manager approves it. It stays your shift until then."
        : "The schedule changes as soon as they say yes. It stays your shift until then.";

  if (fixed && !mine.length) return <div className="card muted">You have no upcoming shifts to swap.</div>;
  return (
    <ActionForm action={action} submitLabel={manage ? "Swap now" : mode === "open" ? "Offer the shift" : "Send"}>
      <div className="grid2">
        {fixed ? <input type="hidden" name="employeeName" value={name} /> : (
          <label className="field">{manage ? "Whose shift" : "Your name"}
            <select name="employeeName" value={name} onChange={(e) => { setName(e.target.value); setShiftId(""); }} required>
              <option value="" disabled>Pick a name</option>
              {team.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <label className="field">{fixed ? "Which of your shifts" : "Which shift"}
          <select name="shiftId" value={shift ? shiftId : ""} onChange={(e) => setShiftId(e.target.value)} required>
            <option value="" disabled>{!name ? "Pick a name first" : mine.length ? "Pick a shift" : "No upcoming shifts"}</option>
            {mine.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-label="Kind of swap">
        <label className="check"><input type="radio" name="mode" value="cover" checked={mode === "cover"} onChange={() => setMode("cover")} /> Someone is covering it</label>
        <label className="check"><input type="radio" name="mode" value="trade" checked={mode === "trade"} onChange={() => setMode("trade")} /> Trade for one of their shifts</label>
        <label className="check"><input type="radio" name="mode" value="open" checked={mode === "open"} onChange={() => setMode("open")} /> Nobody yet, offer it to the team</label>
      </div>
      {mode !== "open" && (
        <div className="grid2">
          <label className="field">{mode === "trade" ? "Trading with" : "Who's covering"}
            <select name="coverName" value={others.includes(cover) ? cover : ""} onChange={(e) => { setCover(e.target.value); setTradeId(""); }} required>
              <option value="" disabled>Pick a teammate</option>
              {others.map((n) => <option key={n} value={n}>{n}{working(n)}</option>)}
            </select>
          </label>
          {mode === "trade" && (
            <label className="field">{manage ? "Shift taken in return" : "Shift you'd take"}
              <select name="tradeShiftId" value={trade ? tradeId : ""} onChange={(e) => setTradeId(e.target.value)} required>
                <option value="" disabled>{!cover ? "Pick a teammate first" : theirs.length ? "Pick a shift" : "They have no upcoming shifts"}</option>
                {theirs.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      <label className="field">Note<input name="details" placeholder="Optional" maxLength={1000} autoComplete="off" /></label>
      <p className="small muted">{next}</p>
    </ActionForm>
  );
}
