"use client";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function ShiftForm({ action, days, names }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; days: string[]; names: string[] }) {
  return (
    <ActionForm action={action} submitLabel="Add shift">
      <div className="grid2">
        <label className="field">Employee<input name="employeeName" list="staff-names" required autoComplete="off" /></label>
        <datalist id="staff-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
        <label className="field">Day
          <select name="shiftDate" defaultValue={days[0]}>
            {days.map((d) => <option key={d} value={d}>{DAY[new Date(`${d}T12:00:00Z`).getUTCDay()]} {d.slice(5).replace("-", "/")}</option>)}
          </select>
        </label>
        <label className="field">Start<input type="time" name="startTime" defaultValue="10:00" required /></label>
        <label className="field">End<input type="time" name="endTime" defaultValue="18:00" required /></label>
        <label className="field">Break (minutes)<input name="breakMinutes" inputMode="numeric" defaultValue="0" /></label>
        <label className="field">Position<input name="position" placeholder="Line, register, prep…" /></label>
      </div>
      <label className="field">Notes<input name="notes" placeholder="Optional" /></label>
    </ActionForm>
  );
}
