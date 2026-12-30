"use client";
import { Lilita_One } from "next/font/google";
import { useEffect, useRef } from "react";
import { crewFoods, posterRange, posterSignOff, posterTheme } from "@/domain/poster";
import { DAY_NOTE_LABEL, sameName, shortRange } from "@/domain/schedule";
import type { BoardData, BoardPerson, BoardShift } from "./boardTypes";
import "./poster.css";

const fun = Lilita_One({ subsets: ["latin"], weight: "400", preload: false });

/** Printable area in CSS px that fits both US Letter and A4 landscape with 8mm margins. */
const PAGE_W = 990;
const PAGE_H = 725;

const DAY: Record<string, string> = { Sun: "Sunday", Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday" };

/** Finds the biggest size at which the whole week fits on one page, then stretches the rows to fill it. */
function fit(el: HTMLElement) {
  const at = (zoom: number) => {
    el.style.width = `${PAGE_W / zoom}px`;
    el.style.minHeight = "0";
    return el.offsetHeight * zoom <= PAGE_H;
  };
  el.style.setProperty("zoom", "1");
  let lo = 0.3, hi = 1.05;
  if (at(hi)) lo = hi;
  else for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid)) lo = mid;
    else hi = mid;
  }
  el.style.width = `${PAGE_W / lo}px`;
  el.style.minHeight = `${PAGE_H / lo}px`;
  el.style.setProperty("zoom", String(lo));
}

/** The week as a poster for the wall. Only shows on paper; the board on screen stays as it is. */
export function SchedulePoster({ data: d, people, shifts }: { data: BoardData; people: BoardPerson[]; shifts: BoardShift[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => fit(el);
    let live = true;
    run();
    // The poster is hidden until it prints, so ask for its font now and measure again once it's here.
    document.fonts.load(`20px ${fun.style.fontFamily}`).then(() => live && run(), () => {});
    window.addEventListener("beforeprint", run);
    return () => {
      live = false;
      window.removeEventListener("beforeprint", run);
    };
  }, [d, people, shifts]);

  const theme = posterTheme(d.weekStart);
  const foods = crewFoods([...d.rosterNames, ...d.people.map((p) => p.name)]);
  const on = (name: string | null, date: string) => shifts.filter((s) => s.shiftDate === date && (name === null ? !s.employeeName : sameName(s.employeeName, name)));
  const working = people.filter((p) => shifts.some((s) => sameName(s.employeeName, p.name)));
  // "Off" goes by the whole schedule: someone working a position the board is filtered away from isn't off.
  const worksOn = (name: string, date?: string) => d.shifts.some((s) => sameName(s.employeeName, name) && (!date || s.shiftDate === date));
  const off = people.filter((p) => !worksOn(p.name));
  const openShifts = shifts.some((s) => !s.employeeName);

  const chips = (list: BoardShift[], position: string | null) =>
    list.map((s) => {
      const extra = [s.position && s.position.toLowerCase() !== position?.toLowerCase() ? s.position : null, s.breakMinutes > 0 ? `${s.breakMinutes}m break` : null].filter(Boolean).join(" · ");
      return (
        <div key={s.id} className="po-shift" style={{ ["--c" as string]: s.color }}>
          <b>{shortRange(s.startTime, s.endTime)}</b>
          {extra && <span>{extra}</span>}
          {s.notes && <span className="po-shift-note">{s.notes}</span>}
        </div>
      );
    });

  return (
    <div ref={ref} className="poster" aria-hidden style={{ ["--fun" as string]: fun.style.fontFamily, ["--main" as string]: theme.main, ["--dark" as string]: theme.dark, ["--tint" as string]: theme.tint, ["--on" as string]: theme.on }}>
      <div className="po-awning">{Array.from({ length: 25 }, (_, i) => <i key={i} />)}</div>
      <div className="po-top">
        <div>
          <div className="po-title">{d.storeName} crew</div>
          <div className="po-range">{posterRange(d.days[0].date, d.days[6].date)}</div>
        </div>
        {d.weekNote && <div className="po-weeknote">{d.weekNote}</div>}
      </div>

      <div className="po-grid po-days">
        <div />
        {d.days.map((day) => (
          <div key={day.date} className="po-day">
            <div className="po-dayname"><b>{DAY[day.dow]}</b><span>{Number(day.date.slice(8))}</span></div>
            {day.closed && <div className="po-closed">{day.closed.startsWith("Closed") ? day.closed : `Closed: ${day.closed}`}</div>}
            {d.notes.filter((x) => x.noteDate === day.date).map((x) => (
              <div key={x.id} className="po-note">
                <b>{(DAY_NOTE_LABEL[x.kind] ?? DAY_NOTE_LABEL.note).icon} {x.title}</b>
                {(x.atTime || x.headcount !== null) && <span>{[x.atTime && shortRange(x.atTime, x.atTime).split("–")[0], x.headcount !== null && `for ${x.headcount}`].filter(Boolean).join(", ")}</span>}
                {x.details && <span>{x.details}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className="po-rows">
        {working.map((p) => (
          <div key={p.name} className="po-grid po-row">
            <div className="po-who">
              <span className="po-food" style={{ ["--c" as string]: p.color }}>{foods.get(p.name.trim().toLowerCase())}</span>
              <div>
                <div className="po-name">{p.name}</div>
                <div className="po-job">{[p.position, `${Math.round(p.hours * 100) / 100} h`].filter(Boolean).join(" · ")}</div>
              </div>
            </div>
            {d.days.map((day) => {
              const list = on(p.name, day.date);
              return (
                <div key={day.date} className="po-cell">
                  {list.length ? chips(list, p.position) : day.closed || worksOn(p.name, day.date) ? null : <div className="po-off">{p.dayStatus[day.date]?.kind === "off" ? "🌴 time off" : "off"}</div>}
                </div>
              );
            })}
          </div>
        ))}
        {openShifts && (
          <div className="po-grid po-row po-open">
            <div className="po-who">
              <span className="po-food">🙋</span>
              <div>
                <div className="po-name">Up for grabs</div>
                <div className="po-job">Want one? Tell a manager</div>
              </div>
            </div>
            {d.days.map((day) => <div key={day.date} className="po-cell">{chips(on(null, day.date), null)}</div>)}
          </div>
        )}
      </div>

      <div className="po-foot">
        <span className="po-signoff">{posterSignOff(d.weekStart)}</span>
        {off.length > 0 && <span>Off all week: {off.map((p) => p.name).join(", ")}</span>}
      </div>
    </div>
  );
}
