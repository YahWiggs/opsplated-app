import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { can } from "@/server/access";
import { locationToday } from "@/server/services/ops";
import { canSeeEveryonesHours, hoursWeek, missedClockOuts, myClock, type HoursDay, type HoursPerson } from "@/server/services/timeClock";
import { requireLocationCtx } from "@/server/session";
import { shortDate, weekLabel } from "@/lib/format";
import { dayOfWeek, localDateTime, startOfWeek } from "@/domain/calendar";
import type { Decimal } from "@/domain/money";
import { clockLabel } from "@/domain/ops";
import { shortRange } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { localTime } from "@/domain/timeClock";
import { ActionButton, ActionForm } from "../../kitchen/ui";
import { clockAction, clockInSomeoneAction, deleteTimeEntryAction, saveTimeEntryAction, setTimeClockAction } from "./actions";
import { ClockCard } from "./ClockCard";
import { EntryForm } from "./EntryForm";

export const metadata: Metadata = { title: "Hours" };

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const h = (d: Decimal) => `${Number(d.toFixed(2))} h`;

function Difference({ d }: { d: Decimal | null }) {
  if (d === null) return <span className="muted">—</span>;
  const n = Number(d.toFixed(2));
  // A few minutes either way isn't worth a color.
  return <span className={n >= 0.1 ? "tone-warn" : n <= -0.1 ? "tone-bad" : ""}>{n > 0 ? "+" : ""}{n} h</span>;
}

const Flags = ({ day }: { day: HoursDay }) => (
  <span className="row" style={{ gap: 4 }}>
    {day.onClock && <span className="pill ok">On the clock</span>}
    {day.flags.map((f) => <span key={f.text} className={`pill ${f.tone}`}>{f.text}</span>)}
  </span>
);

const Planned = ({ day }: { day: HoursDay }) => (day.shifts.length ? <>{day.shifts.map((s) => shortRange(s.startTime, s.endTime)).join(", ")}</> : <span className="muted">Off</span>);

function Clocked({ day, timezone }: { day: HoursDay; timezone: string }) {
  if (!day.entries.length) return <span className="muted">—</span>;
  return (
    <>
      {day.entries.map((e) => (
        <div key={e.id}>
          {clockLabel(localTime(e.clockIn, timezone))} – {e.clockOut ? clockLabel(localTime(e.clockOut, timezone)) : e.missed ? "?" : "now"}
          {e.breakMinutes > 0 && <span className="small muted"> · {e.breakMinutes} min break</span>}
          {e.editedAt && <span className="small muted"> · edited by a manager</span>}
          {e.note && <div className="small muted">{e.note}</div>}
        </div>
      ))}
    </>
  );
}

export default async function Hours({ params, searchParams }: PageProps<"/l/[locationId]/schedule/hours">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:schedule", "kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const everyone = canSeeEveryonesHours(ctx);
  const { loc, weekStart: thisWeek } = await locationToday(db, ctx);
  const weekStart = typeof sp.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? startOfWeek(sp.week, loc.weekStart) : thisWeek;
  const [week, clock, missed] = await Promise.all([hoursWeek(db, ctx, weekStart), myClock(db, ctx), manage ? missedClockOuts(db, ctx) : Promise.resolve([])]);
  const { since, today, timezone, people } = week;
  const base = `/l/${locationId}/schedule`;

  if (!since && !manage) redirect(base);
  if (!since && !people.some((p) => p.days.some((d) => d.entries.length))) {
    return (
      <div className="stack">
        <h1>Hours</h1>
        <div className="card stack">
          <p>The time clock is off for this store. Turn it on and your team can clock in and out from their own logins. You&apos;ll see their hours next to the schedule here.</p>
          <p className="small muted">This tracks hours only. Labor cost still comes from the labor files you import, so nothing is counted twice.</p>
          <ActionButton run={setTimeClockAction.bind(null, locationId, true)} label="Turn on the time clock" tone="primary" />
        </div>
      </div>
    );
  }

  const one = everyone ? people.find((p) => p.staffId && p.staffId === sp.person) : people[0];
  const link = (w: string, person?: string | null) => `${base}/hours?week=${w}${person ? `&person=${person}` : ""}`;
  const canEdit = manage && !!since;
  const todays = weekStart === thisWeek ? people.map((p) => ({ p, day: p.days.find((d) => d.date === today)! })).filter(({ day }) => day.shifts.length || day.entries.length) : [];
  const shown = people.filter((p) => p.scheduled.gt(0) || p.days.some((d) => d.entries.length));
  const openNow = new Set(todays.filter(({ day }) => day.onClock).map(({ p }) => p.staffId));

  const editButtons = (p: HoursPerson, day: HoursDay) => {
    if (!canEdit || !p.staffId || day.date > today) return null;
    const save = (id: string | null) => saveTimeEntryAction.bind(null, locationId, id, p.staffId!);
    return (
      <span className="row" style={{ gap: 6, marginTop: 6 }}>
        {day.entries.map((e) => (
          <EntryForm
            key={`${e.id}-${e.updatedAt.getTime()}`}
            label={e.missed ? "Add clock-out" : "Fix"}
            title={`${p.name}'s hours`}
            values={{ date: localDateTime(e.clockIn, timezone).date, inTime: localTime(e.clockIn, timezone), outTime: e.clockOut ? localTime(e.clockOut, timezone) : "", breakMinutes: e.breakMinutes, note: e.note ?? "" }}
            save={save(e.id)}
            remove={deleteTimeEntryAction.bind(null, locationId, e.id)}
          />
        ))}
        <EntryForm label="Add hours" title={`Add hours for ${p.name}`} values={{ date: day.date, inTime: "", outTime: "", breakMinutes: 0, note: "" }} save={save(null)} />
      </span>
    );
  };

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>{one && everyone ? one.name : everyone ? "Hours" : "My hours"}</h1>
          <p className="muted">Hours clocked next to hours scheduled, {weekLabel(weekStart, addDays(weekStart, 6))}.</p>
        </div>
        <div className="round-tabs">
          <Link href={link(addDays(weekStart, -7), everyone ? one?.staffId : null)}>← Week before</Link>
          {weekStart !== thisWeek && <Link href={link(thisWeek, everyone ? one?.staffId : null)}>This week</Link>}
          {weekStart < thisWeek && <Link href={link(addDays(weekStart, 7), everyone ? one?.staffId : null)}>Week after →</Link>}
        </div>
      </div>
      {!since && <p className="notice info">The time clock is off. These are the hours recorded while it was on.</p>}
      {clock && (clock.me || !manage) && !(everyone && one) && <ClockCard locationId={locationId} timezone={timezone} clock={clock} />}
      {since && missed.length > 0 && (
        <div className="notice warn">
          <b>Missing a clock-out:</b>{" "}
          {missed.map((m, i) => <span key={m.id}>{i > 0 && ", "}<Link href={link(startOfWeek(m.workDate, loc.weekStart), m.staffId)}>{m.name}, {shortDate(m.workDate)}</Link></span>)}. These count as 0 hours until you add the time.
        </div>
      )}

      {one ? (
        <>
          {everyone && <p className="small"><Link href={link(weekStart)}>← Everyone</Link></p>}
          <div className="cards sched-stats">
            <div className="card stat"><div className="label">Scheduled</div><div className="value">{h(one.scheduled)}</div></div>
            <div className="card stat"><div className="label">Worked</div><div className="value">{h(one.worked)}</div></div>
            <div className="card stat"><div className="label">Difference</div><div className="value"><Difference d={one.difference} /></div><div className="note">finished days only</div></div>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Day</th><th>Scheduled</th><th>Clocked</th><th className="num">Worked</th><th className="num">Difference</th><th>Notes</th></tr></thead>
              <tbody>
                {one.days.map((d) => (
                  <tr key={d.date}>
                    <td><strong>{DOW[dayOfWeek(d.date)]}</strong> {shortDate(d.date)}</td>
                    <td><Planned day={d} /></td>
                    <td><Clocked day={d} timezone={timezone} />{editButtons(one, d)}</td>
                    <td className="num">{d.entries.length ? h(d.worked) : ""}</td>
                    <td className="num"><Difference d={d.difference} /></td>
                    <td><Flags day={d} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!manage && <p className="small muted">Something wrong? Ask a manager to fix it.</p>}
        </>
      ) : everyone && (
        <>
          {weekStart === thisWeek && since && (
            <>
              <h2>Today</h2>
              {todays.length === 0 ? <div className="card muted">Nobody is scheduled or clocked in today.</div> : (
                <div className="tablewrap">
                  <table>
                    <thead><tr><th>Name</th>{canEdit && <th>Clock</th>}<th>Scheduled</th><th>Clocked</th><th>Notes</th></tr></thead>
                    <tbody>
                      {todays.map(({ p, day }) => (
                        <tr key={p.staffId ?? p.name}>
                          <td>{p.staffId ? <Link href={link(weekStart, p.staffId)}><strong>{p.name}</strong></Link> : <strong>{p.name}</strong>}</td>
                          {canEdit && (
                            <td>
                              {p.staffId && p.active ? (
                                <ActionButton key={day.onClock ? "out" : "in"} run={clockAction.bind(null, locationId, p.staffId, day.onClock ? "out" : "in")} label={day.onClock ? "Clock out" : "Clock in"} />
                              ) : <span className="small muted">{p.staffId ? "Inactive" : "Not on the employee list"}</span>}
                            </td>
                          )}
                          <td><Planned day={day} /></td>
                          <td><Clocked day={day} timezone={timezone} /></td>
                          <td><Flags day={day} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {canEdit && (
                <details className="card">
                  <summary style={{ color: "inherit" }}>Clock in someone who isn&apos;t listed</summary>
                  <ActionForm action={clockInSomeoneAction.bind(null, locationId)} submitLabel="Clock in" className="stack" resetOnSuccess>
                    <label className="field">Employee
                      <select name="staffId" required defaultValue="">
                        <option value="" disabled>Pick someone</option>
                        {people.filter((p) => p.staffId && p.active && !openNow.has(p.staffId)).map((p) => <option key={p.staffId} value={p.staffId!}>{p.name}</option>)}
                      </select>
                    </label>
                  </ActionForm>
                </details>
              )}
            </>
          )}
          <h2>Week</h2>
          {shown.length === 0 ? <div className="card muted">No shifts or clock-ins this week.</div> : (
            <div className="tablewrap">
              <table>
                <thead><tr><th>Name</th><th className="num">Scheduled</th><th className="num">Worked</th><th className="num">Difference</th><th>Check</th></tr></thead>
                <tbody>
                  {shown.map((p) => {
                    const issues = p.days.filter((d) => d.date <= today && d.flags.length);
                    return (
                      <tr key={p.staffId ?? p.name}>
                        <td>{p.staffId ? <Link href={link(weekStart, p.staffId)}><strong>{p.name}</strong></Link> : <strong>{p.name}</strong>}{!p.active && <span className="small muted"> inactive</span>}</td>
                        <td className="num">{h(p.scheduled)}</td>
                        <td className="num">{h(p.worked)}</td>
                        <td className="num"><Difference d={p.difference} /></td>
                        <td>{issues.map((d) => <div key={d.date} className="small"><b>{DOW[dayOfWeek(d.date)]}</b> {d.flags.map((f) => f.text).join(", ")}</div>)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted">The difference covers finished days only. Hours here don&apos;t change labor cost, which comes from your labor files.</p>
          {manage && (since
            ? <ActionButton run={setTimeClockAction.bind(null, locationId, false)} label="Turn off the time clock" confirm="Nobody will be able to clock in. Turn it off?" />
            : <ActionButton run={setTimeClockAction.bind(null, locationId, true)} label="Turn on the time clock" tone="primary" />)}
        </>
      )}
    </div>
  );
}
