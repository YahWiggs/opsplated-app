"use client";
import { useState } from "react";
import type { Availability } from "@/domain/ops";
import type { ScheduleResult } from "../actions";
import { ActionForm } from "../../kitchen/ui";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
type Mode = "any" | "off" | "times";

/** One person's week: any time, can't work, or a from/to window for each day. */
export function AvailabilityForm({ action, name, current }: { action: (p: ScheduleResult, f: FormData) => Promise<ScheduleResult>; name: string; current: Availability[] }) {
  const [modes, setModes] = useState<Mode[]>(() =>
    DAY.map((_, d) => {
      const a = current.find((x) => x.weekday === d);
      return !a ? "any" : a.unavailable ? "off" : a.fromTime || a.toTime ? "times" : "any";
    }),
  );
  return (
    <ActionForm action={action} submitLabel="Save availability" className="stack">
      <input type="hidden" name="employeeName" value={name} />
      <div className="tablewrap">
        <table>
          <thead><tr><th>Day</th><th>Available</th><th>From</th><th>To</th></tr></thead>
          <tbody>
            {DAY.map((d, i) => {
              const a = current.find((x) => x.weekday === i);
              return (
                <tr key={d}>
                  <td><strong>{d}</strong></td>
                  <td>
                    <select name={`mode${i}`} value={modes[i]} onChange={(e) => setModes(modes.map((m, j) => (j === i ? (e.target.value as Mode) : m)))} aria-label={`${d} availability`}>
                      <option value="any">Any time</option>
                      <option value="times">Between times</option>
                      <option value="off">Can&apos;t work</option>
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
    </ActionForm>
  );
}
