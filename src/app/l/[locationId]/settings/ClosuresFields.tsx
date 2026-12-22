"use client";
import { useState } from "react";
import { type ClosureSettings, HOLIDAYS, type WeekHours } from "@/domain/closures";
import { shortDate } from "@/lib/format";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const blank = () => ({ open: null, close: null });

/** The next date a yearly holiday falls on. */
function nextDate(date: (year: number) => string, today: string) {
  const year = Number(today.slice(0, 4));
  return date(year) >= today ? date(year) : date(year + 1);
}

export function ClosuresFields({ initial, weekStart, today }: { initial: ClosureSettings; weekStart: number; today: string }) {
  const [hours, setHours] = useState<WeekHours>(initial.storeHours ?? DAYS.map(blank));
  const [holidays, setHolidays] = useState(initial.closedHolidays);
  const [dates, setDates] = useState(initial.closedDates);
  const setDay = (i: number, day: WeekHours[number]) => setHours(hours.map((d, j) => (j === i ? day : d)));
  const unset = hours.every((d) => d && !d.open && !d.close);
  const order = DAYS.map((_, i) => (i + weekStart) % 7);
  const first = hours[order[0]];
  const value: ClosureSettings = { storeHours: unset ? null : hours, closedHolidays: holidays, closedDates: dates };

  return (
    <fieldset className="stack plain">
      <legend>Store hours and closed days</legend>
      <span className="small muted">Closed days show $0 in estimated sales and need no prep, and they don&apos;t count as missing sales. If you do open on one, type your own sales estimate for it on the schedule.</span>
      <input type="hidden" name="closures" value={JSON.stringify(value)} />
      <div className="hours">
        {order.map((i, row) => {
          const day = hours[i];
          return (
            <div key={i} className="hours-row">
              <label className="check"><input type="checkbox" checked={day !== null} onChange={(e) => setDay(i, e.target.checked ? blank() : null)} /> {DAYS[i]}</label>
              {day ? (
                <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                  <input type="time" aria-label={`${DAYS[i]} opens`} value={day.open ?? ""} onChange={(e) => setDay(i, { ...day, open: e.target.value || null })} />
                  <span className="muted">to</span>
                  <input type="time" aria-label={`${DAYS[i]} closes`} value={day.close ?? ""} onChange={(e) => setDay(i, { ...day, close: e.target.value || null })} />
                </span>
              ) : <span className="muted">Closed</span>}
              {row === 0 && first?.open && first.close && (
                <button type="button" className="btn small secondary" onClick={() => setHours(hours.map((d) => d && { ...first }))}>Use for every open day</button>
              )}
            </div>
          );
        })}
      </div>
      <strong className="small">Closed every year on</strong>
      <div className="row">
        {HOLIDAYS.map((h) => (
          <label key={h.key} className="check">
            <input type="checkbox" checked={holidays.includes(h.key)} onChange={(e) => setHolidays(e.target.checked ? [...holidays, h.key] : holidays.filter((k) => k !== h.key))} /> {h.label} <span className="small muted">({shortDate(nextDate(h.date, today))})</span>
          </label>
        ))}
      </div>
      <strong className="small">Other closed days</strong>
      {dates.map((d, i) => (
        <div key={i} className="row" style={{ gap: 8 }}>
          <input type="date" aria-label="Closed date" value={d.date} onChange={(e) => setDates(dates.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} style={{ width: "auto" }} required />
          <input aria-label="Reason" placeholder="Reason, like Remodel" maxLength={60} value={d.name} onChange={(e) => setDates(dates.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} style={{ width: "auto", flex: "1 1 140px", maxWidth: 280 }} />
          <button type="button" className="btn small secondary" onClick={() => setDates(dates.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn small secondary" style={{ justifySelf: "start" }} onClick={() => setDates([...dates, { date: "", name: "" }])}>Add a closed day</button>
    </fieldset>
  );
}
