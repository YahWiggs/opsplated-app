import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { approvedTimeOff, knownStaffNames, locationToday, shiftsForWeek } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { startOfWeek } from "@/domain/calendar";
import { shiftHours } from "@/domain/ops";
import { sum } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { copyWeekAction, deleteShiftAction, saveShiftAction } from "../actions";
import { ActionButton } from "../ui";
import { ShiftForm } from "./ShiftForm";

export const metadata: Metadata = { title: "Schedule" };

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function clock(t: string) {
  const [h, m] = t.split(":").map(Number);
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`;
}

const hrs = (d: { toFixed: (n: number) => string }) => Number(d.toFixed(2)).toString();

export default async function Schedule({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/schedule">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { loc, today, weekStart: thisWeek } = await locationToday(db, ctx);
  const week = typeof sp.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? startOfWeek(sp.week, loc.weekStart) : thisWeek;
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const manage = can(ctx.role, "ops:manage");
  const [shifts, timeOff, names] = await Promise.all([
    shiftsForWeek(db, ctx, week),
    approvedTimeOff(db, ctx, week, days[6]),
    manage ? knownStaffNames(db, ctx) : Promise.resolve([]),
  ]);
  const people = [...new Set(shifts.map((s) => s.employeeName))].sort((a, b) => a.localeCompare(b));
  const hoursOf = (list: typeof shifts) => sum(list.map((s) => shiftHours(s.startTime, s.endTime, s.breakMinutes)));
  const isOff = (name: string, d: string) => timeOff.some((t) => t.employeeName.toLowerCase() === name.toLowerCase() && t.startDate! <= d && t.endDate! >= d);
  const base = `/l/${locationId}/kitchen`;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <h1>Schedule</h1>
        <div className="row">
          <Link className="btn small secondary" href={`?week=${addDays(week, -7)}`}>← Prev week</Link>
          {week !== thisWeek && <Link className="btn small secondary" href="?">This week</Link>}
          <Link className="btn small secondary" href={`?week=${addDays(week, 7)}`}>Next week →</Link>
        </div>
      </div>
      <p className="muted">Week of {shortDate(week)} – {shortDate(days[6])} · {shifts.length} shifts · {hrs(hoursOf(shifts))} scheduled hours</p>

      {timeOff.length > 0 && (
        <div className="notice warn">
          Approved time off this week:
          <ul>{timeOff.map((t) => <li key={t.id}>{t.employeeName}: {shortDate(t.startDate)}{t.endDate !== t.startDate ? ` – ${shortDate(t.endDate)}` : ""}</li>)}</ul>
        </div>
      )}

      {shifts.length === 0 ? (
        <div className="card stack">
          <p className="muted">No shifts this week.</p>
          {manage && <div><ActionButton run={copyWeekAction.bind(null, locationId, week)} label="Copy last week's schedule" tone="primary" /></div>}
        </div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                {days.map((d) => <th key={d} style={d === today ? { background: "var(--warnbg)" } : undefined}>{DAY[new Date(`${d}T12:00:00Z`).getUTCDay()]} {shortDate(d)}</th>)}
                <th className="num">Hours</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const mine = shifts.filter((s) => s.employeeName === p);
                return (
                  <tr key={p}>
                    <td><strong>{p}</strong></td>
                    {days.map((d) => {
                      const cell = mine.filter((s) => s.shiftDate === d);
                      const off = isOff(p, d);
                      return (
                        <td key={d} className={off && cell.length ? "flag-cell" : undefined} style={{ minWidth: 96 }}>
                          {cell.map((s) => (
                            <div key={s.id} className="small" style={{ marginBottom: 4 }}>
                              <span className="num" style={{ textAlign: "left" }}>{clock(s.startTime)}–{clock(s.endTime)}</span>
                              {s.position && <div className="muted">{s.position}</div>}
                              {s.notes && <div className="muted">{s.notes}</div>}
                              {manage && <ActionButton run={deleteShiftAction.bind(null, locationId, s.id)} label="Remove" confirm="Remove?" />}
                            </div>
                          ))}
                          {off && <span className="pill warn">Off</span>}
                        </td>
                      );
                    })}
                    <td className="num">{hrs(hoursOf(mine))}</td>
                  </tr>
                );
              })}
              <tr>
                <td><strong>Total hours</strong></td>
                {days.map((d) => <td key={d} className="num">{hrs(hoursOf(shifts.filter((s) => s.shiftDate === d)))}</td>)}
                <td className="num"><strong>{hrs(hoursOf(shifts))}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {manage && (
        <>
          <h2>Add a shift</h2>
          <ShiftForm action={saveShiftAction.bind(null, locationId, null)} days={days} names={names} />
          <p className="small muted">Hours are paid hours (break minutes taken out). A shift that ends after midnight counts on the day it starts.</p>
        </>
      )}
    </div>
  );
}
