import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { rosterLogins } from "@/server/services/checklistAssignments";
import { listAvailability } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { getScheduleSettings, listRoster, shiftsBetween } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { usd } from "@/lib/format";
import { sameName, shortRange, totalHours } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { ActionButton } from "../../kitchen/ui";
import { linkLoginAction, saveStaffAction } from "../actions";
import { StaffForm } from "./StaffForm";

export const metadata: Metadata = { title: "Employees" };

const DAY = ["S", "M", "T", "W", "T", "F", "S"];

export default async function Employees({ params, searchParams }: PageProps<"/l/[locationId]/schedule/employees">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["ops:manage", "labor:read"]);
  const manage = can(ctx, "ops:manage");
  const showPay = can(ctx, "labor:read");
  const showInactive = sp.show === "inactive";
  const { weekStart } = await locationToday(db, ctx);
  const [roster, availability, shifts, settings] = await Promise.all([
    listRoster(db, ctx, { includeInactive: true }),
    listAvailability(db, ctx),
    shiftsBetween(db, ctx, weekStart, addDays(weekStart, 6)),
    getScheduleSettings(db, ctx),
  ]);
  const loginFor = manage ? await rosterLogins(db, ctx) : null;
  const list = roster.filter((r) => r.active !== showInactive);
  const inactiveCount = roster.filter((r) => !r.active).length;
  const colorOf = (p: string | null) => settings.positions.find((x) => p && x.name.toLowerCase() === p.toLowerCase())?.color ?? "#5b7083";
  const base = `/l/${locationId}/schedule/employees`;

  const loginCell = (r: (typeof roster)[number], m: ReturnType<NonNullable<typeof loginFor>>) => {
    const login = m.logins.find((l) => l.userId === m.selected);
    const pick = <Link href={`${base}/${r.id}#checklists`}>{login ? "Someone else" : "Pick login"}</Link>;
    if (login && !m.suggested) return login.name;
    return (
      <>
        <span className="pill warn">Not linked</span>
        <div className="row" style={{ gap: 6, marginTop: 4 }}>
          {login && <ActionButton run={linkLoginAction.bind(null, locationId, r.id, login.userId)} label={`Link to ${login.name}`} />}
          {pick}
        </div>
      </>
    );
  };

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>Employees</h1>
          <p className="muted">Everyone you schedule: positions, pay, when they can work and how many hours they want.</p>
          {settings.requireLogin && <p className="muted">Only people linked to a login can be given shifts. <Link href={`/l/${locationId}/schedule/settings`}>Change in Setup</Link></p>}
        </div>
        <div className="round-tabs">
          <a href="?" aria-current={!showInactive ? "page" : undefined}>Active ({roster.length - inactiveCount})</a>
          <a href="?show=inactive" aria-current={showInactive ? "page" : undefined}>Inactive ({inactiveCount})</a>
        </div>
      </div>

      {list.length === 0 ? (
        <div className="card muted">{showInactive ? "No inactive employees." : "No employees yet. Add your team below, or import a labor file and they'll be added for you."}</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Positions</th>
                {showPay && <th className="num">Pay</th>}
                {manage && <th>Login</th>}
                {manage && <th>Phone</th>}
                <th>Availability</th>
                <th className="num">Hours wanted</th>
                <th className="num">This week</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const mine = availability.filter((a) => sameName(a.employeeName, r.name));
                const hours = Number(totalHours(shifts.filter((s) => sameName(s.employeeName, r.name))).toFixed(2));
                const max = r.maxHoursWeek ? Number(r.maxHoursWeek) : null;
                const min = r.minHoursWeek ? Number(r.minHoursWeek) : null;
                return (
                  <tr key={r.id}>
                    <td>
                      <span className="pdot" style={{ background: colorOf(r.jobTitle) }} aria-hidden />
                      <Link href={`${base}/${r.id}`}><strong>{r.name}</strong></Link>
                      {r.notes && <div className="small muted" style={{ maxWidth: 260 }}>{r.notes}</div>}
                    </td>
                    <td className="small">
                      {r.jobTitle ?? <span className="muted">—</span>}
                      {r.jobs.length > 0 && <div className="muted">{r.jobs.map((j) => j.position).join(", ")}</div>}
                    </td>
                    {showPay && (
                      <td className="num">
                        {r.weeklySalary ? <>{usd(r.salaryAmount)}/{r.salaryPeriod === "year" ? "yr" : "wk"}{r.salaryPeriod === "year" && <div className="small muted">{usd(r.weeklySalary)}/wk</div>}</> : r.hourlyRate ? usd(r.hourlyRate) : <span className="pill warn">not set</span>}
                        {!r.weeklySalary && r.jobs.filter((j) => j.rate).map((j) => <div key={j.position} className="small muted">{j.position} {usd(j.rate)}</div>)}
                      </td>
                    )}
                    {loginFor && <td className="small">{loginCell(r, loginFor(r))}</td>}
                    {manage && <td className="small">{r.phone ?? ""}</td>}
                    <td className="small">
                      {mine.length === 0 ? <span className="muted">Any time</span> : (
                        <span className="avail-mini">
                          {DAY.map((d, i) => {
                            const a = mine.find((x) => x.weekday === i);
                            const t = !a ? "any" : a.unavailable ? "off" : a.fromTime || a.toTime ? "part" : "any";
                            return <span key={i} className={`am ${t}`} title={a && t === "part" ? shortRange(a.fromTime ?? "00:00", a.toTime ?? "23:59") : t}>{d}</span>;
                          })}
                        </span>
                      )}
                    </td>
                    <td className="num small">{min !== null || max !== null ? `${min ?? 0}–${max ?? "∞"}` : "—"}{r.maxDaysWeek ? <div className="muted">≤{r.maxDaysWeek} days</div> : null}</td>
                    <td className={`num ${max !== null && hours > max ? "tone-bad" : min !== null && hours < min ? "tone-warn" : ""}`}>{hours} h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {manage && !showInactive && (
        <>
          <h2>Add an employee</h2>
          <StaffForm action={saveStaffAction.bind(null, locationId, null)} values={null} positions={settings.positions.map((p) => p.name)} payEditable={can(ctx, "labor:manage")} submitLabel="Add employee" />
        </>
      )}
    </div>
  );
}
