import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { can } from "@/server/access";
import { getKitchenSettings, listCheckpoints, locationToday, readingsForDate, recentTempDays } from "@/server/services/ops";
import { tempSignoff } from "@/server/services/kitchen";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { clockLabel, lateReadings, nextRound, onRound, pickTempItems, stationKey, stationPick } from "@/domain/ops";
import { addDays } from "@/domain/sales/sales";
import { addCheckpointsAction, logReadingsAction, moveCheckpointAction, saveCheckpointAction } from "../actions";
import { saveTempChecksAction, saveTempPicksAction, signTempLogAction } from "../extraActions";
import { rangeLabel } from "../labels";
import { Editable } from "../ui";
import { BulkAddForm, CheckpointForm, Logged, MoveButtons, ReadingsForm, SignoffForm, StationList, TempChecksForm, TempPicksForm } from "./TempForms";

export const metadata: Metadata = { title: "Temp logs" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function TempLogs({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/temps">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:temps", "ops:manage"]);
  const { today, loc } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && DATE.test(sp.date) && sp.date <= today ? sp.date : today;
  const logger = can(ctx, "kitchen:temps");
  const manager = can(ctx, "ops:manage");
  const [checkpoints, readings, days, settings, signoff] = await Promise.all([
    listCheckpoints(db, ctx, true),
    readingsForDate(db, ctx, date),
    recentTempDays(db, ctx, addDays(today, -13)),
    getKitchenSettings(db, ctx),
    tempSignoff(db, ctx, date),
  ]);
  const checks = settings.checks;
  const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: loc.timezone });
  const logged = readings.map(({ r }) => ({ checkpointId: r.checkpointId, round: r.round }));
  const active = pickTempItems(checkpoints.filter((c) => c.active), checks, logged, date, settings.tempPicks);
  const requested = Number(sp.check);
  const round = checks.some((c) => c.round === requested) ? requested : nextRound(checks, active, logged);
  const past = date < today;
  const canEditPast = past && logger && manager && checkpoints.length > 0;
  const entering = past ? canEditPast && sp.check !== undefined : logger;
  // Temps taken on paper can be for any item, so a past day lists them all instead of that day's picks.
  const roundItems = past
    ? checkpoints.filter((c) => (c.active && onRound({ rounds: c.rounds }, round)) || logged.some((l) => l.checkpointId === c.id && l.round === round))
    : active.filter((c) => onRound(c, round));

  // Latest reading per item and check (readings come newest first).
  const latest = new Map<string, (typeof readings)[number]["r"]>();
  for (const { r } of readings) {
    const key = `${r.checkpointId}:${r.round ?? 0}`;
    if (!latest.has(key)) latest.set(key, r);
  }
  const loggedThisRound: Record<string, Logged> = {};
  for (const c of roundItems) {
    const r = latest.get(`${c.id}:${round}`);
    if (r) loggedThisRound[c.id] = { tempF: r.tempF, inRange: r.inRange, correctiveAction: r.correctiveAction, initials: r.initials };
  }
  const roundDone = (n: number) => {
    const items = active.filter((c) => onRound(c, n));
    return items.length > 0 && items.every((c) => latest.has(`${c.id}:${n}`));
  };
  const dueOn = new Map(active.map((c) => [c.id, c.due]));
  const gridItems = checkpoints.filter((c) => c.active || readings.some(({ r }) => r.checkpointId === c.id)).map((c) => ({ ...c, due: dueOn.get(c.id) ?? [] }));
  const sections = [...Map.groupBy(active.filter((c) => c.station), (c) => stationKey(c.station)).values()].map((items) => ({
    station: items[0].station!,
    items: items.length,
    count: stationPick(items[0].station, items.map((c) => c.kind), settings.tempPicks),
  }));
  const late = lateReadings(readings, loc.timezone, loc.businessDayCutoff);
  const changedSinceSignoff = signoff && readings.some(({ r }) => late.ids.has(r.id) && r.createdAt > signoff.createdAt);
  const checkLabel = (n: number | null) => checks.find((c) => c.round === n)?.label ?? (n ? `Check ${n}` : "—");
  const outOfRange = readings.filter(({ r }) => !r.inRange);
  const base = `/l/${locationId}/kitchen`;
  const qs = (extra: Record<string, string | number>) => {
    const p = new URLSearchParams();
    if (date !== today) p.set("date", date);
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return `?${p.toString()}`;
  };

  return (
    <div className="stack">
      <p className="small no-print"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Temp logs</h1>
          <p className="muted">{loc.name} · {date === today ? "Today" : shortDate(date)} · {checks.filter((r) => roundDone(r.round)).length} of {checks.length} checks done{signoff ? ` · signed off by ${signoff.initials}` : ""}</p>
        </div>
        <form className="row no-print" method="get">
          <input type="date" name="date" defaultValue={date} max={today} aria-label="Date" style={{ width: "auto" }} />
          <button className="btn small secondary">Show day</button>
        </form>
      </div>

      {canEditPast && !entering && (
        <div className="row no-print">
          <Link className="btn small" href={qs({ check: round })}>Add or edit temps</Link>
          <span className="small muted">For temps taken on paper, or to fix a mistake.</span>
        </div>
      )}

      {entering && (
        !past && active.length === 0 ? (
          <div className="notice info no-print">Start with <strong>Temp check setup</strong> below: add everything you temp, in the order you walk the line. Then log each check here.</div>
        ) : (
          <div className="stack no-print">
            <div className="round-tabs" aria-label="Check">
              {checks.map((r) => (
                <Link key={r.round} href={qs({ check: r.round })} aria-current={r.round === round ? "page" : undefined}>
                  {r.label} <span className="small">· {clockLabel(r.time)}</span> {roundDone(r.round) ? "✓" : ""}
                </Link>
              ))}
            </div>
            {roundItems.length === 0 ? (
              <div className="card muted">No items are set to be temped on this check.</div>
            ) : (
              <ReadingsForm key={date} action={logReadingsAction.bind(null, locationId, past ? date : null)} pastDay={past ? shortDate(date) : undefined} checkpoints={roundItems} round={round} label={checks.find((c) => c.round === round)?.label ?? ""} logged={loggedThisRound} />
            )}
            {past && <p className="small"><Link href={qs({})}>Done editing</Link></p>}
          </div>
        )
      )}

      <h2>{date === today ? "Today's log" : `Log for ${shortDate(date)}`}</h2>
      {gridItems.length === 0 ? <div className="card muted">No items set up yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Safe range</th>
                {checks.map((r) => <th key={r.round} style={{ textAlign: "center" }}>{r.label}<div className="small muted" style={{ fontWeight: 500 }}>{clockLabel(r.time)}</div></th>)}
              </tr>
            </thead>
            <tbody>
              {gridItems.map((c, i) => (
                <Fragment key={c.id}>
                {c.station && c.station !== gridItems[i - 1]?.station && (
                  <tr><th colSpan={2 + checks.length} style={{ position: "static", background: "#eef2fb" }}>{c.station}</th></tr>
                )}
                <tr>
                  <td><strong>{c.name}</strong>{!c.active && <span className="pill" style={{ marginLeft: 6 }}>Removed</span>}</td>
                  <td className="small">{rangeLabel(c.minF, c.maxF)}</td>
                  {checks.map(({ round: n }) => {
                    const r = latest.get(`${c.id}:${n}`);
                    if (!r && !onRound(c, n)) return <td key={n} className="temp-cell small muted" title="Not temped on this check">·</td>;
                    if (!r) return <td key={n} className="temp-cell missing">—</td>;
                    return (
                      <td key={n} className={`temp-cell ${r.inRange ? "ok" : "bad"}`} title={r.correctiveAction ?? undefined}>
                        {Number(r.tempF)}°{late.ids.has(r.id) && "*"}
                        {r.initials && <div className="small" style={{ fontWeight: 500 }}>{r.initials}</div>}
                      </td>
                    );
                  })}
                </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {gridItems.length > 0 && <p className="small muted">— means no temp yet. A dot means the item wasn&apos;t picked for that check.{late.ids.size > 0 && " * means it was entered after the day was over."}</p>}

      {late.saves.length > 0 && (
        <>
          <h3>Entered after the day was over</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Entered</th><th>By</th><th>Check</th><th>What changed</th></tr></thead>
              <tbody>
                {late.saves.map((s) => (
                  <tr key={s.key}>
                    <td>{when(s.enteredAt)}</td>
                    <td>{s.enteredBy ?? ""}</td>
                    <td>{checkLabel(s.round)}</td>
                    <td>
                      {s.added > 0 && <div>Added {s.added} temp{s.added === 1 ? "" : "s"}</div>}
                      {s.changed.map((c, i) => <div key={i}>{c.name}: {Number(c.from)}° changed to {Number(c.to)}°</div>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {outOfRange.length > 0 && (
        <>
          <h3>Out of temp and corrective actions</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Check</th><th>Item</th><th className="num">Temp</th><th>Corrective action</th><th>By</th></tr></thead>
              <tbody>
                {outOfRange.map(({ r, name }) => (
                  <tr key={r.id} className="flag-error">
                    <td>{checkLabel(r.round)}</td>
                    <td>{name}</td>
                    <td className="num">{Number(r.tempF)}°F</td>
                    <td>{r.correctiveAction}</td>
                    <td>{r.initials ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {signoff && (
        <div className="notice ok">Signed off by manager <strong>{signoff.initials}</strong> on {when(signoff.createdAt)}{signoff.note ? `: ${signoff.note}` : ""}</div>
      )}
      {changedSinceSignoff && <div className="notice warn">Temps were added or changed after this sign-off.{manager && " Review them and sign again."}</div>}
      {manager && readings.length > 0 && (!signoff || changedSinceSignoff) && (
        <SignoffForm action={signTempLogAction.bind(null, locationId, date)} />
      )}

      <div className="no-print stack">
        <h2>Last 14 days</h2>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Date</th><th className="num">Readings</th><th className="num">Out of temp</th></tr></thead>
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
        <p className="small muted">Print this page (Ctrl+P or ⌘P) for a paper copy of the day&apos;s log for inspections.</p>

        {logger && (
          <>
            <h2>Temp check setup</h2>
            <p className="small muted">Everything that gets temped, in the order your line is set up. The log follows this order. To take an item off the log, open it and uncheck Active; its past readings stay.</p>
            {manager && (
              <>
                <h3>Checks and times</h3>
                <TempChecksForm action={saveTempChecksAction.bind(null, locationId)} checks={checks} lateAfterMinutes={settings.lateAfterMinutes} />
                {sections.length > 0 && (
                  <>
                    <h3>How many to temp in each section</h3>
                    <TempPicksForm action={saveTempPicksAction.bind(null, locationId)} sections={sections} />
                  </>
                )}
                <h3>Items to temp</h3>
              </>
            )}
            <StationList stations={[...new Set(checkpoints.flatMap((c) => (c.station ? [c.station] : [])))]} />
            <CheckpointForm action={saveCheckpointAction.bind(null, locationId, null)} checks={checks} />
            <BulkAddForm action={addCheckpointsAction.bind(null, locationId)} />
            {checkpoints.length > 0 && (
              <div className="card stack">
                {checkpoints.map((c, i) => (
                  <Editable
                    key={c.id}
                    summary={
                      <span className="row" style={{ gap: 10 }}>
                        <span className="muted num" style={{ minWidth: 22 }}>{i + 1}.</span>
                        <span>{c.station && <span className="muted">{c.station}: </span>}{c.name} <span className="small muted">· {rangeLabel(c.minF, c.maxF)}{c.rounds?.length ? ` · ${checks.filter((k) => c.rounds!.includes(k.round)).map((k) => k.label).join(", ")} only` : ""}</span> {!c.active && <span className="pill">Removed</span>}</span>
                        <MoveButtons
                          up={moveCheckpointAction.bind(null, locationId, c.id, "up")}
                          down={moveCheckpointAction.bind(null, locationId, c.id, "down")}
                          first={i === 0}
                          last={i === checkpoints.length - 1}
                        />
                      </span>
                    }
                  >
                    <CheckpointForm action={saveCheckpointAction.bind(null, locationId, c.id)} initial={c} checks={checks} />
                  </Editable>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
