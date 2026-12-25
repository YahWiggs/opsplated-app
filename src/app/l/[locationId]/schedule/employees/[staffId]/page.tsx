import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/server/access";
import { assignableChecklists, employeeLogins } from "@/server/services/checklistAssignments";
import { listAvailability } from "@/server/services/kitchen";
import { listRequests, locationToday } from "@/server/services/ops";
import { getScheduleSettings, listRoster, shiftsBetween } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { dayOfWeek } from "@/domain/calendar";
import { sameName, shortRange, totalHours } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { AssignChecklists } from "../../../kitchen/checklists/AssignChecklists";
import { assignEmployeeChecklistsAction } from "../../../kitchen/extraActions";
import { ActionButton } from "../../../kitchen/ui";
import { saveAvailabilityAction, saveStaffAction, setStaffActiveAction } from "../../actions";
import { REQUEST_KIND_LABEL } from "../../labels";
import { AvailabilityForm } from "../AvailabilityForm";
import { StaffForm } from "../StaffForm";

export const metadata: Metadata = { title: "Employee" };

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TONE: Record<string, string> = { pending: "warn", approved: "ok", denied: "bad", withdrawn: "" };

export default async function Employee({ params }: PageProps<"/l/[locationId]/schedule/employees/[staffId]">) {
  const { locationId, staffId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["ops:manage", "labor:read"]);
  const manage = can(ctx, "ops:manage");
  const roster = await listRoster(db, ctx, { includeInactive: true });
  const r = roster.find((x) => x.id === staffId);
  if (!r) notFound();
  const { today, weekStart } = await locationToday(db, ctx);
  const [availability, shifts, requests, settings] = await Promise.all([
    listAvailability(db, ctx),
    shiftsBetween(db, ctx, addDays(weekStart, -28), addDays(today, 42)),
    listRequests(db, ctx),
    getScheduleSettings(db, ctx),
  ]);
  const [match, lists] = manage ? await Promise.all([employeeLogins(db, ctx, r), assignableChecklists(db, ctx)]) : [null, []];
  const mine = shifts.filter((s) => sameName(s.employeeName, r.name));
  const upcoming = mine.filter((s) => s.shiftDate >= today);
  const recentWeeks = [0, 1, 2, 3].map((i) => {
    const start = addDays(weekStart, -7 * (i + 1));
    return { start, hours: Number(totalHours(mine.filter((s) => s.shiftDate >= start && s.shiftDate <= addDays(start, 6))).toFixed(2)) };
  });
  const avg = recentWeeks.reduce((t, w) => t + w.hours, 0) / recentWeeks.length;
  const theirRequests = requests.filter((q) => sameName(q.employeeName, r.name));
  const base = `/l/${locationId}/schedule/employees`;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Employees</Link></p>
      <div className="spread">
        <div>
          <h1>{r.name}</h1>
          <p className="muted">{r.jobTitle ?? "No position set"}{r.hireDate ? ` · hired ${shortDate(r.hireDate)}` : ""}{!r.active && " · inactive"}</p>
        </div>
        {manage && (
          r.active
            ? <ActionButton run={setStaffActiveAction.bind(null, locationId, r.id, false)} label="Make inactive" confirm="Take them off the schedule list?" />
            : <ActionButton run={setStaffActiveAction.bind(null, locationId, r.id, true)} label="Reactivate" tone="primary" />
        )}
      </div>

      <div className="cards">
        <div className="card stat"><div className="label">Upcoming shifts</div><div className="value">{upcoming.length}</div><div className="note">{Number(totalHours(upcoming).toFixed(2))} h in the next 6 weeks</div></div>
        <div className="card stat"><div className="label">Average week</div><div className="value">{avg.toFixed(1)} h</div><div className="note">last 4 weeks: {recentWeeks.map((w) => w.hours).join(" · ")}</div></div>
        <div className="card stat"><div className="label">Hours wanted</div><div className="value">{r.minHoursWeek || r.maxHoursWeek ? `${Number(r.minHoursWeek ?? 0)}–${r.maxHoursWeek ? Number(r.maxHoursWeek) : "∞"}` : "—"}</div><div className="note">{r.maxDaysWeek ? `at most ${r.maxDaysWeek} days a week` : "no day limit"}</div></div>
      </div>

      {manage && (
        <>
          <h2>Profile and pay</h2>
          <StaffForm
            action={saveStaffAction.bind(null, locationId, r.id)}
            values={r}
            positions={settings.positions.map((p) => p.name)}
            payEditable={can(ctx, "labor:manage")}
            submitLabel="Save"
          />
          {match && (
            <AssignChecklists
              action={assignEmployeeChecklistsAction.bind(null, locationId, r.id)}
              checklists={lists}
              logins={match.logins}
              selected={match.selected}
              suggested={match.suggested}
              pickLogin
              setupHref={`/l/${locationId}/kitchen/checklists?view=setup`}
              teamHref={can(ctx, "members:manage") ? `/l/${locationId}/team` : undefined}
            />
          )}
          <h2>When they can work</h2>
          <p className="small muted">Shifts outside this get a warning on the schedule.</p>
          <AvailabilityForm
            action={saveAvailabilityAction.bind(null, locationId)}
            name={r.name}
            current={availability.filter((a) => sameName(a.employeeName, r.name)).map((a) => ({ weekday: a.weekday, unavailable: a.unavailable, fromTime: a.fromTime, toTime: a.toTime }))}
          />
        </>
      )}

      <h2>Upcoming shifts</h2>
      {upcoming.length === 0 ? <div className="card muted">Nothing scheduled.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Day</th><th>Time</th><th>Position</th><th>Note</th></tr></thead>
            <tbody>
              {upcoming.map((s) => (
                <tr key={s.id}>
                  <td><Link href={`/l/${locationId}/schedule?week=${s.shiftDate}`}>{DOW[dayOfWeek(s.shiftDate)]} {shortDate(s.shiftDate)}</Link></td>
                  <td className="num" style={{ textAlign: "left" }}>{shortRange(s.startTime, s.endTime)}</td>
                  <td>{s.position ?? ""}</td>
                  <td className="small">{s.notes ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Requests</h2>
      {theirRequests.length === 0 ? <div className="card muted">No requests.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Request</th><th>When</th><th>Details</th><th>Status</th></tr></thead>
            <tbody>
              {theirRequests.map((q) => (
                <tr key={q.id}>
                  <td>{REQUEST_KIND_LABEL[q.kind]}</td>
                  <td>{q.startDate ? `${shortDate(q.startDate)}${q.endDate && q.endDate !== q.startDate ? ` – ${shortDate(q.endDate)}` : ""}${q.fromTime && q.toTime ? `, ${shortRange(q.fromTime, q.toTime)}` : ""}` : "—"}</td>
                  <td className="small">{q.details ?? ""}</td>
                  <td><span className={`pill ${TONE[q.status]}`} style={{ textTransform: "capitalize" }}>{q.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
