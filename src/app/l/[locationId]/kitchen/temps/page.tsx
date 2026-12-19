import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { listCheckpoints, locationToday, readingsForDate, recentTempDays } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { addDays } from "@/domain/sales/sales";
import { logReadingsAction, saveCheckpointAction } from "../actions";
import { Editable } from "../ui";
import { rangeLabel } from "../labels";
import { CheckpointForm, ReadingsForm } from "./TempForms";

export const metadata: Metadata = { title: "Temp logs" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function TempLogs({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/temps">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { today, loc } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && DATE.test(sp.date) && sp.date <= today ? sp.date : today;
  const manage = can(ctx.role, "ops:manage");
  const logger = can(ctx.role, "ops:log");
  const [checkpoints, readings, days] = await Promise.all([
    listCheckpoints(db, ctx, true),
    readingsForDate(db, ctx, date),
    recentTempDays(db, ctx, addDays(today, -13)),
  ]);
  const active = checkpoints.filter((c) => c.active);
  const base = `/l/${locationId}/kitchen`;
  const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: loc.timezone });

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Temp logs</h1>

      {date === today && logger && (
        active.length === 0 ? (
          <div className="notice info">{manage ? "Add the coolers, freezers and hot wells you check below, then log temps here." : "A manager needs to add the units to check first."}</div>
        ) : (
          <>
            <h2>Log a round of checks</h2>
            <ReadingsForm action={logReadingsAction.bind(null, locationId)} checkpoints={active} />
          </>
        )
      )}

      <div className="spread">
        <h2>{date === today ? "Today's readings" : `Readings for ${shortDate(date)}`}</h2>
        <form className="row" method="get">
          <input type="date" name="date" defaultValue={date} max={today} aria-label="Date" style={{ width: "auto" }} />
          <button className="btn small secondary">Show</button>
        </form>
      </div>
      {readings.length === 0 ? <div className="card muted">No readings logged{date === today ? " yet today" : " that day"}.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Time</th><th>Check</th><th className="num">Temp</th><th>Safe range</th><th>Status</th><th>Corrective action</th><th>By</th></tr></thead>
            <tbody>
              {readings.map(({ r, name }) => (
                <tr key={r.id} className={r.inRange ? undefined : "flag-error"}>
                  <td>{time(r.takenAt)}</td>
                  <td>{name}</td>
                  <td className="num">{Number(r.tempF)}°F</td>
                  <td className="small">{rangeLabel(r.minF, r.maxF)}</td>
                  <td>{r.inRange ? <span className="pill ok">OK</span> : <span className="pill bad">Out of range</span>}</td>
                  <td className="small">{r.correctiveAction ?? ""}</td>
                  <td>{r.initials ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Last 14 days</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Date</th><th className="num">Readings</th><th className="num">Out of range</th></tr></thead>
          <tbody>
            {Array.from({ length: 14 }, (_, i) => addDays(today, -i)).map((d) => {
              const row = days.find((x) => x.date === d);
              return (
                <tr key={d} className={!row ? "flag-warn" : row.outOfRange ? "flag-error" : undefined}>
                  <td><Link href={`?date=${d}`}>{shortDate(d)}</Link></td>
                  <td className="num">{row?.readings ?? <span className="muted">none</span>}</td>
                  <td className="num">{row?.outOfRange ?? 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {manage && (
        <>
          <h2>What gets checked</h2>
          <CheckpointForm action={saveCheckpointAction.bind(null, locationId, null)} />
          {checkpoints.length > 0 && (
            <div className="card stack">
              {checkpoints.map((c) => (
                <Editable
                  key={c.id}
                  summary={<span>{c.name} <span className="small muted">· {rangeLabel(c.minF, c.maxF)}</span> {!c.active && <span className="pill">Inactive</span>}</span>}
                >
                  <CheckpointForm action={saveCheckpointAction.bind(null, locationId, c.id)} initial={c} />
                </Editable>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
