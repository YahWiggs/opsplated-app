"use client";
import { useState } from "react";
import type { Availability } from "@/domain/ops";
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

type Mode = "any" | "off" | "times";

/** One person's week: Any time, Not available, or a from/to window for each day. Picking a name loads what's on file. */
export function AvailabilityForm({ action, names, current }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; names: string[]; current: Record<string, Availability[]> }) {
  const [name, setName] = useState("");
  const [loaded, setLoaded] = useState(0);
  const existing = Object.entries(current).find(([n]) => n.toLowerCase() === name.trim().toLowerCase())?.[1];
  const [modes, setModes] = useState<Mode[]>(() => DAY.map(() => "any"));
  return (
    <ActionForm action={action} submitLabel="Save availability">
      <label className="field" style={{ maxWidth: 320 }}>Employee
        <input
          name="employeeName"
          list="avail-names"
          required
          autoComplete="off"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            const found = Object.entries(current).find(([n]) => n.toLowerCase() === e.target.value.trim().toLowerCase())?.[1];
            if (found) {
              setModes(DAY.map((_, d) => {
                const a = found.find((x) => x.weekday === d);
                return !a ? "any" : a.unavailable ? "off" : a.fromTime || a.toTime ? "times" : "any";
              }));
              setLoaded(loaded + 1);
            }
          }}
        />
      </label>
      <datalist id="avail-names">{[...new Set([...names, ...Object.keys(current)])].map((n) => <option key={n} value={n} />)}</datalist>
      <div className="tablewrap" key={loaded}>
        <table>
          <thead><tr><th>Day</th><th>Available</th><th>From</th><th>To</th></tr></thead>
          <tbody>
            {DAY.map((d, i) => {
              const a = existing?.find((x) => x.weekday === i);
              return (
                <tr key={d}>
                  <td><strong>{d}</strong></td>
                  <td>
                    <select name={`mode${i}`} value={modes[i]} onChange={(e) => setModes(modes.map((m, j) => (j === i ? (e.target.value as Mode) : m)))} aria-label={`${d} availability`}>
                      <option value="any">Any time</option>
                      <option value="times">Between times</option>
                      <option value="off">Not available</option>
                    </select>
                  </td>
                  <td><input type="time" name={`from${i}`} defaultValue={a?.fromTime ?? ""} disabled={modes[i] !== "times"} aria-label={`${d} from`} /></td>
                  <td><input type="time" name={`to${i}`} defaultValue={a?.toTime ?? ""} disabled={modes[i] !== "times"} aria-label={`${d} to`} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {existing && <p className="small muted">Loaded what&apos;s on file for {name.trim()}. Saving replaces it.</p>}
    </ActionForm>
  );
}
