import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { can } from "@/server/access";
import { locationToday } from "@/server/services/ops";
import { canSeeSchedule, scheduleWeekData } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { dayOfWeek, startOfWeek } from "@/domain/calendar";
import { clockLabel } from "@/domain/ops";
import { costByDay, coverage, DAY_NOTE_LABEL, laborPct, sameName, shortRange, span, timeOffHits, totalHours, type StaffLike, withPayrollTax } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { shortDate, usd } from "@/lib/format";

export const metadata: Metadata = { title: "Day schedule" };

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default async function DayView({ params, searchParams }: PageProps<"/l/[locationId]/schedule/day">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:schedule", "ops:manage"]);
  if (!canSeeSchedule(ctx)) redirect(`/l/${locationId}/schedule/requests`);
  const { loc, today } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : today;
  const weekStart = startOfWeek(date, loc.weekStart);
  const data = await scheduleWeekData(db, ctx, weekStart);
  const { settings } = data;
  const shifts = data.shifts.filter((s) => s.shiftDate === date).sort((a, b) => (a.startTime < b.startTime ? -1 : 1));
  const notes = data.notes.filter((n) => n.noteDate === date);
  const showPay = can(ctx, "labor:read");

  // Chart range: the location's day, stretched to fit any shift outside it.
  let [from, to] = span(settings.dayStart, settings.dayEnd);
  for (const s of shifts) {
    const [a, b] = span(s.startTime, s.endTime);
    from = Math.min(from, a);
    to = Math.max(to, b);
  }
  from = Math.floor(from / 60) * 60;
  to = Math.ceil(to / 60) * 60;
  const total = to - from;
  const hourPct = (60 / total) * 100;
  const pos = (m: number) => ((m - from) / total) * 100;
  const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const slots = coverage(shifts.filter((s) => s.employeeName), hhmm(from), hhmm(to), 30);
  const peak = Math.max(1, ...slots.map((s) => s.count));
  const colorOf = (p: string | null) => settings.positions.find((x) => p && x.name.toLowerCase() === p.toLowerCase())?.color ?? "#5b7083";
  const staff: StaffLike[] = data.roster.map((r) => ({ name: r.name, hourlyRate: r.hourlyRate, weeklySalary: r.weeklySalary, hireDate: r.hireDate, jobs: r.jobs, minHoursWeek: r.minHoursWeek, maxHoursWeek: r.maxHoursWeek, maxDaysWeek: r.maxDaysWeek }));
  const cost = showPay ? costByDay(data.shifts, withPayrollTax(staff, settings.payrollTaxPercent), settings.overtimeAfter, settings.overtimeRate).get(date)?.cost ?? null : null;
  const f = data.forecast.find((x) => x.date === date);
  const sales = f?.actual ?? f?.forecast?.toFixed(2) ?? null;
  const open = loc.storeHours?.[dayOfWeek(date)];
  const storeDay = f?.closed ? (f.closed.startsWith("Closed") ? f.closed : `Closed: ${f.closed}`) : open?.open && open.close ? `Store open ${clockLabel(open.open)} to ${clockLabel(open.close)}` : null;
  const pct = laborPct(cost, sales);
  const off = data.timeOff.filter((t) => t.status === "approved" && timeOffHits(t, date));
  const hours = totalHours(shifts.filter((s) => s.employeeName));
  const ticks = Array.from({ length: total / 60 + 1 }, (_, i) => from + i * 60);

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>{DOW[dayOfWeek(date)]}, {shortDate(date)}</h1>
          <p className="muted">{shifts.filter((s) => s.employeeName).length} people · {Number(hours.toFixed(2))} hours{data.visible ? "" : " · not posted yet"}{storeDay && ` · ${storeDay}`}</p>
        </div>
        <div className="row no-print">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>‹ Prev day</Link>
          {date !== today && <Link className="btn small secondary" href="?">Today</Link>}
          <Link className="btn small secondary" href={`?date=${addDays(date, 1)}`}>Next day ›</Link>
          <Link className="btn small secondary" href={`/l/${locationId}/schedule?week=${date}`}>Week board</Link>
        </div>
      </div>

      {notes.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          {notes.map((n) => {
            const m = DAY_NOTE_LABEL[n.kind] ?? DAY_NOTE_LABEL.note;
            return (
              <div key={n.id} className={`notice ${m.tone || "info"}`}>
                <strong>{m.icon} {n.title}</strong>
                <span className="small"> · {m.label}{n.atTime ? ` · ${clockLabel(n.atTime)}` : ""}{n.headcount !== null ? ` · ${n.headcount}` : ""}</span>
                {n.details && <div className="small" style={{ whiteSpace: "pre-wrap" }}>{n.details}</div>}
              </div>
            );
          })}
        </div>
      )}

      <div className="cards sched-stats">
        <div className="card stat"><div className="label">On the schedule</div><div className="value">{shifts.filter((s) => s.employeeName).length}</div><div className="note">{shifts.filter((s) => !s.employeeName).length} open shift(s)</div></div>
        <div className="card stat"><div className="label">Peak on the floor</div><div className="value">{Math.max(0, ...slots.map((s) => s.count))}</div><div className="note">{slots.filter((s) => s.count === peak).map((s) => s.label)[0] ?? ""}</div></div>
        {sales && <div className="card stat"><div className="label">{f?.actual ? "Sales" : "Forecast sales"}</div><div className="value">{usd(sales, 0)}</div><div className="note">{f?.actual ? "actual" : f?.managerSet ? "your estimate" : f?.closed ? "closed" : "average of recent same weekdays"}</div></div>}
        {showPay && <div className="card stat"><div className="label">Labor</div><div className="value">{cost ? usd(cost.toFixed(2), 0) : "—"}</div><div className="note">{pct ? `${pct.toFixed(1)}% of sales` : "no sales yet"}{settings.laborTargetPct ? ` · target ${Number(settings.laborTargetPct)}%` : ""}</div></div>}
      </div>

      {off.length > 0 && <p className="notice warn small">Off today: {off.map((t) => `${t.employeeName}${t.fromTime && t.toTime ? ` (${shortRange(t.fromTime, t.toTime)})` : ""}`).join(", ")}</p>}

      {!data.visible ? <div className="card muted">This week isn&apos;t posted yet.</div> : shifts.length === 0 ? <div className="card muted">No shifts this day.</div> : (
        <>
          <div className="timeline" style={{ ["--hour" as string]: `${hourPct}%` }}>
            <div className="tl-head">
              <div className="tl-name small muted" style={{ background: "#f8f9fc", borderBottom: "1px solid var(--line)" }}>Team</div>
              <div className="tl-axis">{ticks.map((t) => <span key={t} style={{ left: `${pos(t)}%` }}>{clockLabel(hhmm(t)).replace(":00", "").replace(" ", "").toLowerCase()}</span>)}</div>
            </div>
            {shifts.map((s) => {
              const [a, b] = span(s.startTime, s.endTime);
              const t = s.employeeName ? data.timeOff.find((x) => x.status === "approved" && sameName(x.employeeName, s.employeeName) && timeOffHits(x, date)) : undefined;
              const offSpan = t?.fromTime && t.toTime ? span(t.fromTime, t.toTime) : t ? [from, to] : null;
              return (
                <div key={s.id} className="tl-row">
                  <div className="tl-name"><strong>{s.employeeName ?? "Open shift"}</strong><div className="small muted">{s.position ?? ""}</div></div>
                  <div className="tl-track">
                    {offSpan && <div className="tl-off" style={{ left: `${pos(offSpan[0])}%`, width: `${pos(offSpan[1]) - pos(offSpan[0])}%` }} title="Time off" />}
                    <div className="tl-bar" style={{ left: `${pos(a)}%`, width: `${pos(b) - pos(a)}%`, ["--c" as string]: colorOf(s.position) }} title={`${shortRange(s.startTime, s.endTime)}${s.breakMinutes ? ` · ${s.breakMinutes} min break` : ""}${s.notes ? ` · ${s.notes}` : ""}`}>
                      {shortRange(s.startTime, s.endTime)}{s.notes ? ` · 💬 ${s.notes}` : ""}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card stack" style={{ gap: 6, overflowX: "auto" }}>
            <strong>People on the floor, every 30 minutes</strong>
            <div className="cov" style={{ marginTop: 18 }}>
              {slots.map((s) => (
                <div key={s.at} className={s.count === peak ? "peak" : undefined} style={{ height: `${(s.count / peak) * 100}%`, minHeight: s.count ? 4 : 0 }} title={`${s.label}: ${s.count}`}>
                  {s.at % 60 === 0 && <span>{s.count}</span>}
                </div>
              ))}
            </div>
            <div className="spread small muted"><span>{slots[0]?.label}</span><span>{slots[slots.length - 1]?.label}</span></div>
          </div>
        </>
      )}
    </div>
  );
}
