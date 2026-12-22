import { shortDate } from "@/lib/format";
import { localDateTime } from "@/domain/calendar";
import { clockLabel } from "@/domain/ops";
import { localTime } from "@/domain/timeClock";
import { ActionButton } from "../../kitchen/ui";
import type { myClock } from "@/server/services/timeClock";
import { clockAction } from "./actions";

/** The signed-in person's own clock: one button, and today's shift. */
export function ClockCard({ locationId, timezone, clock }: { locationId: string; timezone: string; clock: NonNullable<Awaited<ReturnType<typeof myClock>>> }) {
  if (!clock.me) {
    return <div className="card clock-card"><p>To clock in, your login has to be matched to your name on the employee list. Ask a manager to do it on your employee page.</p></div>;
  }
  const { open, missed, shifts } = clock;
  return (
    <div className="card clock-card stack">
      <div className="spread">
        <div>
          <div className="clock-state">{open ? `On the clock since ${clockLabel(localTime(open.clockIn, timezone))}` : "You're not clocked in"}</div>
          <p className="muted">{shifts.length ? `Today's shift: ${shifts.map((s) => `${clockLabel(s.startTime)} to ${clockLabel(s.endTime)}`).join(", ")}` : "No shift on the schedule for you today."}</p>
        </div>
        <ActionButton key={open ? "out" : "in"} run={clockAction.bind(null, locationId, null, open ? "out" : "in")} label={open ? "Clock out" : "Clock in"} tone="primary" />
      </div>
      {open && <p className="small muted">Taking an unpaid break? Clock out, then clock back in when you return.</p>}
      {missed && <p className="notice warn small">You didn&apos;t clock out on {shortDate(localDateTime(missed.clockIn, timezone).date)}. Tell a manager what time you left so they can add it.</p>}
    </div>
  );
}
