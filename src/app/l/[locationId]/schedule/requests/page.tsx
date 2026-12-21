import type { Metadata } from "next";
import { can } from "@/server/access";
import { knownStaffNames, listRequests, locationToday } from "@/server/services/ops";
import { blackoutsBetween, shiftsBetween } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { dayOfWeek } from "@/domain/calendar";
import { sameName, shortRange, timeOffHits } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { decideRequestAction, submitRequestAction, withdrawRequestAction } from "../actions";
import { ActionButton } from "../../kitchen/ui";
import { REQUEST_KIND_LABEL } from "../labels";
import { DecideButtons, RequestForm } from "./RequestForms";

export const metadata: Metadata = { title: "Employee requests" };

const STATUS_TONE: Record<string, string> = { pending: "warn", approved: "ok", denied: "bad", withdrawn: "" };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function Requests({ params, searchParams }: PageProps<"/l/[locationId]/schedule/requests">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db, user } = await requireLocationCtx(locationId, ["kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const { today } = await locationToday(db, ctx);
  const [rows, names, upcoming, blackouts] = await Promise.all([
    listRequests(db, ctx),
    knownStaffNames(db, ctx),
    shiftsBetween(db, ctx, today, addDays(today, 60)),
    blackoutsBetween(db, ctx, today, addDays(today, 120)),
  ]);
  const visible = manage ? rows : rows.filter((r) => r.submittedBy === ctx.userId || sameName(r.employeeName, user.name));
  const pending = visible.filter((r) => r.status === "pending");
  const filter = typeof sp.show === "string" ? sp.show : "all";
  const done = visible.filter((r) => r.status !== "pending" && (filter === "all" || r.status === filter || r.kind === filter));
  const shiftLabel = (s: (typeof upcoming)[number]) => `${DOW[dayOfWeek(s.shiftDate)]} ${shortDate(s.shiftDate)} · ${shortRange(s.startTime, s.endTime)}${s.position ? ` · ${s.position}` : ""}`;
  const when = (r: (typeof rows)[number]) => {
    if (!r.startDate) return "—";
    const range = `${shortDate(r.startDate)}${r.endDate && r.endDate !== r.startDate ? ` – ${shortDate(r.endDate)}` : ""}`;
    return r.fromTime && r.toTime ? `${range}, ${shortRange(r.fromTime, r.toTime)}` : range;
  };
  const swappable = upcoming.filter((s) => s.employeeName).map((s) => ({ id: s.id, employeeName: s.employeeName!, label: shiftLabel(s) }));

  return (
    <div className="stack">
      <div>
        <h1>Requests</h1>
        <p className="muted">Time off, shift swaps, open-shift pick-ups and availability changes. Approved time off and swaps show on the schedule right away.</p>
      </div>

      <h2>Waiting for an answer ({pending.length})</h2>
      {pending.length === 0 ? <div className="card muted">Nothing pending.</div> : (
        <div className="stack">
          {pending.map((r) => {
            const shift = r.shiftId ? upcoming.find((s) => s.id === r.shiftId) : undefined;
            const conflicts = r.kind === "time_off"
              ? upcoming.filter((s) => sameName(s.employeeName, r.employeeName) && timeOffHits({ ...r, status: "pending" }, s.shiftDate, s))
              : [];
            const pickUp = r.kind === "shift_swap" && !!r.coverName && sameName(r.coverName, r.employeeName);
            const blocked = r.kind === "time_off" && r.startDate ? blackouts.filter((b) => b.noteDate >= r.startDate! && b.noteDate <= (r.endDate ?? r.startDate!)) : [];
            return (
              <div key={r.id} className={`card req-card kind-${r.kind}`}>
                <div className="spread">
                  <strong>{r.employeeName} · {pickUp ? "Pick up open shift" : REQUEST_KIND_LABEL[r.kind]}</strong>
                  <span className="small muted">{r.kind === "shift_swap" && shift ? shiftLabel(shift) : when(r)} · sent {shortDate(r.createdAt.toISOString().slice(0, 10))}</span>
                </div>
                {r.kind === "shift_swap" && !pickUp && (
                  <p className="small">{r.shiftId ? (shift ? `Give ${shiftLabel(shift)} to ${r.coverName || "an open shift (anyone can pick it up)"}.` : "That shift is no longer on the schedule.") : "No shift picked."}</p>
                )}
                {r.details && <p>{r.details}</p>}
                {manage && conflicts.length > 0 && (
                  <p className="notice warn small">Already scheduled: {conflicts.map(shiftLabel).join("; ")}. Approving doesn&apos;t remove these shifts. Reassign them on the board.</p>
                )}
                {manage && blocked.length > 0 && <p className="notice bad small">Falls on a no-time-off day: {blocked.map((b) => `${shortDate(b.noteDate)} (${b.title})`).join(", ")}.</p>}
                <div className="row">
                  {manage && <DecideButtons decide={decideRequestAction.bind(null, locationId, r.id)} approveLabel={r.kind === "shift_swap" && shift ? "Approve and reassign" : "Approve"} />}
                  {(r.submittedBy === ctx.userId || manage) && <ActionButton run={withdrawRequestAction.bind(null, locationId, r.id)} label="Withdraw" confirm="Withdraw this request?" />}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {can(ctx, "kitchen:requests") && (
        <>
          <h2>New request</h2>
          <RequestForm action={submitRequestAction.bind(null, locationId)} names={names} defaultName={manage ? "" : user.name} shifts={swappable} />
          {blackouts.length > 0 && (
            <p className="small muted">No time off on: {blackouts.map((b) => `${shortDate(b.noteDate)} (${b.title})`).join(", ")}.</p>
          )}
        </>
      )}

      <div className="spread">
        <h2>Answered</h2>
        <div className="round-tabs">
          {[["all", "All"], ["approved", "Approved"], ["denied", "Denied"], ["time_off", "Time off"], ["shift_swap", "Swaps"]].map(([k, l]) => (
            <a key={k} href={`?show=${k}`} aria-current={filter === k ? "page" : undefined}>{l}</a>
          ))}
        </div>
      </div>
      {done.length === 0 ? <div className="card muted">None yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Employee</th><th>Request</th><th>When</th><th>Details</th><th>Status</th><th>Manager note</th></tr></thead>
            <tbody>
              {done.map((r) => (
                <tr key={r.id}>
                  <td>{r.employeeName}</td>
                  <td>{REQUEST_KIND_LABEL[r.kind]}{r.coverName ? <div className="small muted">→ {r.coverName}</div> : null}</td>
                  <td>{when(r)}</td>
                  <td className="small">{r.details ?? ""}</td>
                  <td><span className={`pill ${STATUS_TONE[r.status]}`} style={{ textTransform: "capitalize" }}>{r.status}</span></td>
                  <td className="small">{r.response ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!manage && <p className="small muted">You see your own requests. Approved time off and swaps show on the schedule.</p>}
    </div>
  );
}
