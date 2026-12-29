import type { Metadata } from "next";
import { can } from "@/server/access";
import { knownStaffNames, listRequests, locationToday } from "@/server/services/ops";
import { blackoutsBetween, getScheduleSettings, schedulable } from "@/server/services/schedule";
import { isPickUp, problemsFor, requestShifts, scheduleName, staleReason, swapTeam, upcomingShifts, senderNames } from "@/server/services/shiftSwaps";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { dayOfWeek } from "@/domain/calendar";
import { sameName, shortRange, timeOffHits } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import { answerSwapAction, decideRequestAction, requestSwapAction, submitRequestAction, withdrawRequestAction } from "../actions";
import { ActionButton } from "../../kitchen/ui";
import { REQUEST_KIND_LABEL } from "../labels";
import { DecideButtons, RequestForm } from "./RequestForms";
import { SwapForm } from "./SwapForm";

export const metadata: Metadata = { title: "Employee requests" };

const STATUS_TONE: Record<string, string> = { pending: "warn", approved: "ok", denied: "bad", withdrawn: "" };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function Requests({ params, searchParams }: PageProps<"/l/[locationId]/schedule/requests">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db, user } = await requireLocationCtx(locationId, ["kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const { today } = await locationToday(db, ctx);
  const [rows, names, upcoming, blackouts, team, settings] = await Promise.all([
    listRequests(db, ctx),
    knownStaffNames(db, ctx),
    upcomingShifts(db, ctx),
    blackoutsBetween(db, ctx, today, addDays(today, 120)),
    swapTeam(db, ctx),
    getScheduleSettings(db, ctx),
  ]);
  const me = await scheduleName(db, ctx);
  const ok = await schedulable(db, ctx);
  const visible = manage ? rows : rows.filter((r) => r.submittedBy === ctx.userId || sameName(r.employeeName, me) || sameName(r.coverName, me));
  const pending = visible.filter((r) => r.status === "pending");
  const filter = typeof sp.show === "string" ? sp.show : "all";
  const done = visible.filter((r) => r.status !== "pending" && (filter === "all" || r.status === filter || r.kind === filter));
  const slot = (date: string, from: string | null, to: string | null, position?: string | null) => `${DOW[dayOfWeek(date)]} ${shortDate(date)}${from && to ? ` · ${shortRange(from, to)}` : ""}${position ? ` · ${position}` : ""}`;
  const shiftLabel = (s: (typeof upcoming)[number]) => slot(s.shiftDate, s.startTime, s.endTime, s.position);
  const when = (r: (typeof rows)[number]) => {
    if (!r.startDate) return "—";
    const range = `${shortDate(r.startDate)}${r.endDate && r.endDate !== r.startDate ? ` – ${shortDate(r.endDate)}` : ""}`;
    return r.fromTime && r.toTime ? `${range}, ${shortRange(r.fromTime, r.toTime)}` : range;
  };
  const swaps = pending.filter((r) => r.kind === "shift_swap" && r.shiftId);
  const found = await requestShifts(db, ctx, swaps);
  const problems = new Map(manage ? await Promise.all(swaps.map(async (r) => [r.id, await problemsFor(db, ctx, r)] as const)) : []);
  const senders = await senderNames(db, ctx, swaps.map((r) => r.submittedBy));
  const askedMe = pending.filter((r) => r.coverStatus === "asked" && sameName(r.coverName, me));
  const waiting = pending.filter((r) => !askedMe.includes(r));
  // A shift with a swap waiting can't be put in another one.
  const taken = new Set(rows.filter((r) => r.status === "pending").flatMap((r) => [r.shiftId, r.tradeShiftId]));
  const swappable = upcoming
    .filter((s) => s.employeeName && !taken.has(s.id))
    .map((s) => ({ id: s.id, employeeName: s.employeeName!, date: s.shiftDate, label: shiftLabel(s), time: shortRange(s.startTime, s.endTime) }));
  const myName = team.find((n) => sameName(n, me)) ?? "";

  /** The shifts in a swap and who ends up with each. */
  const swapEnds = (r: (typeof rows)[number]) => {
    const s = r.shiftId ? found.get(r.shiftId) : undefined;
    const t = r.tradeShiftId ? found.get(r.tradeShiftId) : undefined;
    return (
      <div className="swap-ends">
        <div>
          <b>{s ? shiftLabel(s) : r.startDate ? slot(r.startDate, r.fromTime, r.toTime) : "Shift"}</b>
          <span className="small">{isPickUp(r) ? `Open shift → ${r.employeeName}` : `${r.employeeName} → ${r.coverName ?? "open shift, anyone can pick it up"}`}</span>
        </div>
        {r.tradeShiftId && r.tradeDate && (
          <div>
            <b>{t ? shiftLabel(t) : slot(r.tradeDate, r.tradeFromTime, r.tradeToTime)}</b>
            <span className="small">{r.coverName} → {r.employeeName}</span>
          </div>
        )}
      </div>
    );
  };

  const swapSection = can(ctx, "kitchen:requests") && (
    <>
      <h2 id="swap">Swap a shift</h2>
      <SwapForm
        key={typeof sp.swap === "string" ? sp.swap : ""}
        action={requestSwapAction.bind(null, locationId)}
        shifts={swappable}
        team={team}
        covers={team.filter(ok)}
        me={manage ? "" : myName}
        manage={manage}
        needsApproval={settings.swapNeedsApproval}
        initialShift={typeof sp.swap === "string" ? sp.swap : undefined}
      />
    </>
  );

  return (
    <div className="stack">
      <div>
        <h1>Requests</h1>
        <p className="muted">Time off, shift swaps, open-shift pick-ups and availability changes. Approved time off and swaps show on the schedule right away.</p>
      </div>

      {askedMe.length > 0 && (
        <>
          <h2>Can you take this shift?</h2>
          <div className="stack">
            {askedMe.map((r) => (
              <div key={r.id} className="card req-card">
                <strong>{r.employeeName} {r.tradeShiftId ? "wants to trade shifts with you" : "asked you to cover a shift"}</strong>
                {swapEnds(r)}
                {r.details && <p>{r.details}</p>}
                <div className="row">
                  <ActionButton run={answerSwapAction.bind(null, locationId, r.id, true)} label={r.tradeShiftId ? "Yes, trade" : "Yes, I'll take it"} tone="primary" />
                  <ActionButton run={answerSwapAction.bind(null, locationId, r.id, false)} label="No, I can't" />
                </div>
                <p className="small muted">{settings.swapNeedsApproval ? "If you say yes, a manager still approves it before the schedule changes." : "If you say yes, the schedule changes right away unless a manager needs to check it."}</p>
              </div>
            ))}
          </div>
        </>
      )}

      {!manage && swapSection}

      <h2>Waiting for an answer ({waiting.length})</h2>
      {waiting.length === 0 ? <div className="card muted">Nothing pending.</div> : (
        <div className="stack">
          {waiting.map((r) => {
            const isSwap = r.kind === "shift_swap" && !!r.shiftId;
            const stale = isSwap ? staleReason(r, found.get(r.shiftId!), r.tradeShiftId ? found.get(r.tradeShiftId) : undefined) : null;
            const flags = problems.get(r.id) ?? [];
            const sender = manage && isSwap && r.submittedBy ? senders.get(r.submittedBy) : undefined;
            const conflicts = r.kind === "time_off"
              ? upcoming.filter((s) => sameName(s.employeeName, r.employeeName) && timeOffHits({ ...r, status: "pending" }, s.shiftDate, s))
              : [];
            const blocked = r.kind === "time_off" && r.startDate ? blackouts.filter((b) => b.noteDate >= r.startDate! && b.noteDate <= (r.endDate ?? r.startDate!)) : [];
            return (
              <div key={r.id} className={`card req-card kind-${r.kind}`}>
                <div className="spread">
                  <strong>{r.employeeName} · {isPickUp(r) ? "Pick up open shift" : r.tradeShiftId ? "Trade shifts" : isSwap && !r.coverName ? "Offer shift to the team" : REQUEST_KIND_LABEL[r.kind]}</strong>
                  <span className="small muted">{isSwap ? "" : `${when(r)} · `}sent {shortDate(r.createdAt.toISOString().slice(0, 10))}</span>
                </div>
                {isSwap && swapEnds(r)}
                {isSwap && (
                  <p className="small">
                    {r.coverStatus === "asked" ? <span className="pill warn">Waiting for {r.coverName} to say yes</span> : <span className="pill warn">Waiting for a manager</span>}{" "}
                    {r.coverStatus === "yes" && `${r.coverName} said yes.`}
                    {manage && r.coverName && !isPickUp(r) && r.coverStatus === null && `${r.coverName} hasn't confirmed in the app. Check with them first.`}
                    {sender && !sameName(sender, r.employeeName) && ` Sent by ${sender}.`}
                  </p>
                )}
                {manage && flags.length > 0 && <p className="notice warn small">If you approve: {flags.join("; ")}.</p>}
                {manage && stale === "retimed" && <p className="notice warn small">The shift&apos;s day or time changed after this was sent. Make sure it still works for them.</p>}
                {stale === "moved" && <p className="notice bad small">Someone else has this shift now, so this can&apos;t go ahead.</p>}
                {stale === "gone" && <p className="notice bad small">That shift was deleted, so this can&apos;t go ahead.</p>}
                {r.details && <p>{r.details}</p>}
                {manage && conflicts.length > 0 && (
                  <p className="notice warn small">Already scheduled: {conflicts.map(shiftLabel).join("; ")}. Approving doesn&apos;t remove these shifts. Reassign them on the board.</p>
                )}
                {manage && blocked.length > 0 && <p className="notice bad small">Falls on a no-time-off day: {blocked.map((b) => `${shortDate(b.noteDate)} (${b.title})`).join(", ")}.</p>}
                <div className="row">
                  {manage && <DecideButtons decide={decideRequestAction.bind(null, locationId, r.id)} approveLabel={isSwap ? (r.coverStatus === "asked" ? "Approve without waiting" : "Approve and update schedule") : "Approve"} />}
                  {r.coverStatus === "yes" && sameName(r.coverName, me) && <ActionButton run={answerSwapAction.bind(null, locationId, r.id, false)} label="I can't anymore" confirm="Take back your yes?" />}
                  {(r.submittedBy === ctx.userId || manage) && <ActionButton run={withdrawRequestAction.bind(null, locationId, r.id)} label="Withdraw" confirm="Withdraw this request?" />}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {manage && swapSection}

      {can(ctx, "kitchen:requests") && (
        <>
          <h2>Time off and other requests</h2>
          <RequestForm action={submitRequestAction.bind(null, locationId)} names={names} defaultName={manage ? "" : me || user.name} />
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
            <thead><tr><th>Employee</th><th>Request</th><th>When</th><th>Details</th><th>Status</th><th>Answer</th></tr></thead>
            <tbody>
              {done.map((r) => (
                <tr key={r.id}>
                  <td>{r.employeeName}</td>
                  <td>{REQUEST_KIND_LABEL[r.kind]}{r.coverName ? <div className="small muted">→ {r.coverName}</div> : null}</td>
                  <td>{when(r)}{r.tradeDate && <div className="small muted">for {slot(r.tradeDate, r.tradeFromTime, r.tradeToTime)}</div>}</td>
                  <td className="small">{r.details ?? ""}</td>
                  <td><span className={`pill ${STATUS_TONE[r.status]}`} style={{ textTransform: "capitalize" }}>{r.status}</span></td>
                  <td className="small">{r.response ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!manage && <p className="small muted">You see your own requests and swaps you were asked about. Approved time off and swaps show on the schedule.</p>}
    </div>
  );
}
