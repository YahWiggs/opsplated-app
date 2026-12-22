"use client";
import Link from "next/link";
import { useState } from "react";
import type { AutoFillReport, AutoFillSource } from "@/server/services/autofill";
import type { BoardData, BoardDay } from "./boardTypes";
import { weekLabel } from "./labels";
import { Modal } from "./Modal";

const money = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayName = (days: BoardDay[], date: string) => {
  const d = days.find((x) => x.date === date);
  return d ? `${d.dow} ${d.label}` : date;
};

/** Pick what the draft starts from, then run it. */
export function AutoFillModal({ data: d, pending, onClose, onRun, onTakeDown }: { data: BoardData; pending: boolean; onClose: () => void; onRun: (s: AutoFillSource) => void; onTakeDown: () => void }) {
  const auto = d.autoFill!;
  const [from, setFrom] = useState<"needs" | "week">(auto.hasNeeds || !auto.weeks.length ? "needs" : "week");
  const [week, setWeek] = useState(auto.weeks[0]?.weekStart ?? "");
  const named = d.shifts.filter((s) => s.employeeName).length;
  if (d.published) {
    return (
      <Modal title="Auto-fill this week" onClose={onClose}>
        <p>This week is posted, so the team would see the draft right away. Take it down first, then post it again when you&apos;re happy with it.</p>
        <div className="row">
          <button type="button" className="btn" disabled={pending} onClick={onTakeDown}>Take down and continue</button>
          <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Auto-fill this week" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); onRun(from === "needs" ? { from } : { from, week }); }}>
        <div className="role-picker" role="radiogroup" aria-label="Start from">
          <label className={`role-option${from === "needs" ? " on" : ""}`}>
            <input type="radio" name="from" checked={from === "needs"} onChange={() => setFrom("needs")} />
            <strong>My staffing needs</strong>
            <span className="small muted">Fills each shift you said you need with whoever fits best.</span>
          </label>
          <label className={`role-option${from === "week" ? " on" : ""}`}>
            <input type="radio" name="from" checked={from === "week"} onChange={() => setFrom("week")} disabled={!auto.weeks.length} />
            <strong>A past week</strong>
            <span className="small muted">{auto.weeks.length ? "Keeps the same people and shifts, and only fixes the conflicts." : "No past week has shifts yet."}</span>
          </label>
        </div>
        {from === "week" && (
          <label className="field">Which week
            <select value={week} onChange={(e) => setWeek(e.target.value)}>
              {auto.weeks.map((w) => <option key={w.weekStart} value={w.weekStart}>{weekLabel(w.weekStart)} ({w.shifts} shifts)</option>)}
            </select>
          </label>
        )}
        {from === "needs" && !auto.hasNeeds && (
          <p className="notice warn">You haven&apos;t said how many people each day needs yet. <Link href={`/l/${d.locationId}/schedule/staffing`}>Set staffing needs</Link></p>
        )}
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Skips anyone with time off (approved or asked for), not available, or over their hours.</li>
          <li>{named ? `The ${named} shift${named === 1 ? "" : "s"} already on this week stay put.` : "You can change anything afterward."}</li>
          <li>The team won&apos;t see it until you post.</li>
        </ul>
        <div className="row">
          <button className="btn" disabled={pending || (from === "needs" && !auto.hasNeeds)}>{pending ? "Filling…" : "Auto-fill"}</button>
          <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          {from === "needs" && auto.hasNeeds && <Link className="small" href={`/l/${d.locationId}/schedule/staffing`}>Edit staffing needs</Link>}
        </div>
      </form>
    </Modal>
  );
}

/** What the draft did, what it couldn't fill, and how it sits against the labor target. */
export function AutoFillSummary({ report: r, data: d, onClose }: { report: AutoFillReport; data: BoardData; onClose: () => void }) {
  const day = (date: string) => dayName(d.days, date);
  const c = r.cost;
  return (
    <div className="card stack no-print" style={{ gap: 10 }} role="status">
      <div className="spread">
        <h2 style={{ margin: 0 }}>
          {r.filled + r.open.length === 0 ? "Nothing left to fill" : `Filled ${r.filled} shift${r.filled === 1 ? "" : "s"}${r.open.length ? `, left ${r.open.length} open` : ""}`}
        </h2>
        <button type="button" className="btn small secondary" onClick={onClose}>Close</button>
      </div>
      {c && (
        c.over === null ? (
          <p className="small">
            The week costs {money(c.total)} in labor.{" "}
            {c.daysWithoutSales.length ? `To check it against your target, add a sales estimate for ${c.daysWithoutSales.map(day).join(", ")}.` : c.target === null ? <Link href={`/l/${d.locationId}/schedule/settings`}>Set a labor target to check it against</Link> : null}
          </p>
        ) : (
          <p className={`notice ${c.over > 0 ? "warn" : "ok"}`}>
            {c.over > 0 ? `Over your labor target by about ${money(c.over)}: ` : "Within your labor target: "}
            {money(c.total)} is {c.pct}% of {money(c.sales!)} in sales, and your target is {c.target}%.
          </p>
        )
      )}
      {c && c.missingRates > 0 && <p className="small tone-warn">{c.missingRates} shift{c.missingRates === 1 ? " has" : "s have"} no pay rate, so the real cost is higher.</p>}
      {r.open.length > 0 && (
        <div>
          <strong>Nobody fits these</strong>
          <ul className="autofill-list">
            {r.open.map((o, i) => <li key={i}><b>{day(o.date)}, {o.label}</b><span className="small muted">{o.reasons.join(". ")}</span></li>)}
          </ul>
        </div>
      )}
      {r.changed.length > 0 && (
        <div>
          <strong>Changed from that week</strong>
          <ul className="autofill-list">
            {r.changed.map((o, i) => <li key={i}><b>{day(o.date)}, {o.label}: {o.name}</b><span className="small muted">{o.reasons.join(". ")}</span></li>)}
          </ul>
        </div>
      )}
      {r.closed.length > 0 && <p className="small muted">Skipped {r.closed.map((x) => `${day(x.date)} (${x.reason})`).join(", ")}.</p>}
      {r.emptyDays.length > 0 && <p className="small muted">That week had no shifts for {r.emptyDays.map(day).join(", ")}.</p>}
      {r.noPosition.length > 0 && <p className="small tone-warn">Left out because they have no position: {r.noPosition.join(", ")}. <Link href={`/l/${d.locationId}/schedule/employees`}>Set positions</Link></p>}
    </div>
  );
}
