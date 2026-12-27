"use client";
import { Fragment, startTransition, useActionState, useState } from "react";
import { MAX_TEMP_CHECKS, TEMP_DEFAULTS, tempInRange, type TempCheck } from "@/domain/ops";
import type { KitchenResult } from "../actions";
import { rangeLabel } from "../labels";
import { ActionButton, ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;

export interface Checkpoint {
  id: string;
  name: string;
  station: string | null;
  instructions: string | null;
  kind: string;
  minF: string | null;
  maxF: string | null;
  rounds: number[] | null;
  active: boolean;
}

/** What was already logged for an item in the selected check. */
export interface Logged {
  tempF: string;
  inRange: boolean;
  correctiveAction: string | null;
  initials: string | null;
}

function ReadingRow({ cp, logged, past }: { cp: Checkpoint; logged?: Logged; past: boolean }) {
  const [v, setV] = useState("");
  const num = v.trim() !== "" && !Number.isNaN(Number(v));
  const bad = num && !tempInRange(v, cp.minF, cp.maxF);
  return (
    <tr className={bad ? "flag-error" : undefined}>
      <td>
        <strong>{cp.name}</strong>
        <div className="small muted">Safe: {rangeLabel(cp.minF, cp.maxF)}{cp.instructions ? ` · ${cp.instructions}` : ""}</div>
        {logged && (
          <div className="small" style={{ color: logged.inRange ? "var(--ok)" : "var(--bad)" }}>
            Logged {Number(logged.tempF)}°F{logged.initials ? ` by ${logged.initials}` : ""}
          </div>
        )}
        <input type="hidden" name="checkpointId" value={cp.id} />
      </td>
      <td style={{ width: 120 }}>
        <input
          className={`cell num ${num ? (bad ? "temp-bad" : "temp-ok") : ""}`}
          name="tempF"
          inputMode="decimal"
          aria-label={`${cp.name} temperature °F`}
          value={v}
          onChange={(e) => setV(e.target.value)}
          placeholder={logged ? (past ? "change" : "re-temp") : "°F"}
        />
      </td>
      <td style={{ width: 100 }}>{num && (bad ? <span className="pill bad">Out of temp</span> : <span className="pill ok">Good</span>)}</td>
      <td>
        <input
          name="correctiveAction"
          aria-label={`${cp.name} corrective action`}
          placeholder={bad ? "Required: what did you do?" : "Corrective action (if any)"}
          required={bad}
          style={bad ? { borderColor: "var(--bad)" } : undefined}
        />
      </td>
    </tr>
  );
}

/**
 * One check's entry form. It stays mounted when the page moves on to the next check after a save,
 * so the saved message stays visible; the rows remount to clear what was typed.
 */
export function ReadingsForm({ action, checkpoints, round, label, logged, pastDay }: { action: Action; checkpoints: Checkpoint[]; round: number; label: string; logged: Record<string, Logged>; pastDay?: string }) {
  const [res, formAction, pending] = useActionState(action, null);
  const [saves, setSaves] = useState(0);
  const [seen, setSeen] = useState<KitchenResult>(null);
  if (res !== seen) {
    setSeen(res);
    if (res?.ok) setSaves(saves + 1);
  }
  return (
    <form
      action={formAction}
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <input type="hidden" name="round" value={round} />
      {pastDay ? (
        <p className="small muted">Enter the temps taken on {pastDay}. Every item is listed, so fill in the ones on your paper log and leave the rest blank. To fix a temp, type the right one. The log keeps the old temp and shows who made the change and when.</p>
      ) : <p className="small muted">Walk the line in order and enter each temp. Green is good. Red is out of temp and needs a corrective action. Leave an item blank to skip it. Line and soup sections show a few items picked at random, and the pick changes every check.</p>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Temp °F</th><th>Status</th><th>Corrective action</th></tr></thead>
          <tbody key={`${round}-${saves}`}>
            {checkpoints.map((cp, i) => (
              <Fragment key={cp.id}>
                {cp.station && cp.station !== checkpoints[i - 1]?.station && (
                  <tr><th colSpan={4} style={{ position: "static", background: "#eef2fb" }}>{cp.station}</th></tr>
                )}
                <ReadingRow cp={cp} logged={logged[cp.id]} past={!!pastDay} />
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <label className="field" style={{ maxWidth: pastDay ? 240 : 160 }}>{pastDay ? "Initials of who took them" : "Your initials"}<input name="initials" maxLength={8} autoComplete="off" required /></label>
      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{pending ? "Saving…" : `Save ${label} check`}</button>
    </form>
  );
}

export function CheckpointForm({ action, initial, checks }: { action: Action; initial?: Checkpoint; checks: TempCheck[] }) {
  const [kind, setKind] = useState(initial?.kind ?? "cold_hold");
  const [minF, setMin] = useState(initial?.minF ? String(Number(initial.minF)) : TEMP_DEFAULTS.cold_hold.min ?? "");
  const [maxF, setMax] = useState(initial?.maxF ? String(Number(initial.maxF)) : TEMP_DEFAULTS.cold_hold.max ?? "");
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add item"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Item to temp<input name="name" defaultValue={initial?.name} placeholder={initial ? undefined : "Tomatoes, avocado"} required /></label>
        <label className="field">Station<input name="station" list="temp-stations" defaultValue={initial?.station ?? ""} placeholder="Finish table, walk-in…" /></label>
        <label className="field">Type
          <select
            name="kind"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setMin(TEMP_DEFAULTS[e.target.value].min ?? "");
              setMax(TEMP_DEFAULTS[e.target.value].max ?? "");
            }}
          >
            {Object.entries(TEMP_DEFAULTS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}
          </select>
        </label>
        <label className="field">Lowest safe °F<input name="minF" inputMode="decimal" value={minF} onChange={(e) => setMin(e.target.value)} placeholder="none" /></label>
        <label className="field">Highest safe °F<input name="maxF" inputMode="decimal" value={maxF} onChange={(e) => setMax(e.target.value)} placeholder="none" /></label>
      </div>
      {!initial && <p className="small muted">Put commas between items to add several at once. Each gets its own line on the log.</p>}
      <label className="field">Instructions (optional)<input name="instructions" defaultValue={initial?.instructions ?? ""} placeholder="Probe the center of the pan" /></label>
      {checks.length > 1 && (
        <fieldset className="row" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small" style={{ fontWeight: 700, marginBottom: 4 }}>Temped on (leave all checked for every check)</legend>
          {checks.map((c) => (
            <label key={c.round} className="check">
              <input type="checkbox" name="rounds" value={c.round} defaultChecked={!initial?.rounds?.length || initial.rounds.includes(c.round)} /> {c.label}
            </label>
          ))}
        </fieldset>
      )}
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (uncheck to remove it from the log; past readings are kept)</label>}
    </ActionForm>
  );
}

export function MoveButtons({ up, down, first, last }: { up: () => Promise<KitchenResult>; down: () => Promise<KitchenResult>; first: boolean; last: boolean }) {
  return (
    <span className="row" style={{ gap: 4 }}>
      {!first && <ActionButton run={up} label="↑ Up" />}
      {!last && <ActionButton run={down} label="↓ Down" />}
    </span>
  );
}

export function BulkAddForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} submitLabel="Add all" resetOnSuccess>
      <label className="field">
        Add several items at once, with commas or new lines between them, in line order
        <textarea name="lines" rows={6} required placeholder={"Walk-in cooler\nFinish table: Sliced tomatoes, Avocado, Pickles\nSoup well: Tomato basil, Chili"} />
        <span className="small muted">Put the station before a colon to group items. Each one gets the type&apos;s default safe range, which you can change after.</span>
      </label>
      <label className="field" style={{ maxWidth: 320 }}>Type
        <select name="kind" defaultValue="cold_hold">{Object.entries(TEMP_DEFAULTS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}</select>
      </label>
    </ActionForm>
  );
}

export function StationList({ stations }: { stations: string[] }) {
  return <datalist id="temp-stations">{stations.map((s) => <option key={s} value={s} />)}</datalist>;
}

/** Names and times of the day's checks (1 to 6). */
export function TempChecksForm({ action, checks, lateAfterMinutes }: { action: Action; checks: TempCheck[]; lateAfterMinutes: number }) {
  const [rows, setRows] = useState(checks.length);
  return (
    <ActionForm action={action} submitLabel="Save checks">
      <p className="small muted">Name each check and when it&apos;s due. A check counts as missed once its time plus the grace period passes. Clear a name and time to remove a check.</p>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row">
          <span className="muted num" style={{ minWidth: 22 }}>{i + 1}.</span>
          <input name="label" defaultValue={checks[i]?.label ?? ""} placeholder="Check name" aria-label={`Check ${i + 1} name`} style={{ maxWidth: 220 }} />
          <input name="time" type="time" defaultValue={checks[i]?.time ?? ""} aria-label={`Check ${i + 1} time`} style={{ maxWidth: 150 }} />
        </div>
      ))}
      {rows < MAX_TEMP_CHECKS && <button type="button" className="btn small secondary" style={{ justifySelf: "start" }} onClick={() => setRows(rows + 1)}>+ Add a check</button>}
      <label className="field" style={{ maxWidth: 260 }}>Late after (minutes)<input name="lateAfterMinutes" type="number" min={0} max={600} defaultValue={lateAfterMinutes} /></label>
    </ActionForm>
  );
}

/** How many items each section temps per check. The app picks which ones. */
export function TempPicksForm({ action, sections }: { action: Action; sections: { station: string; items: number; count: number }[] }) {
  return (
    <ActionForm action={action} submitLabel="Save sections">
      <p className="small muted">For food that shares a cooler or a well, each check can temp a few items instead of all of them. The app picks them at random and gets to the ones not temped yet that day first.</p>
      {sections.map((s) => (
        <label key={s.station} className="row" style={{ gap: 10 }}>
          <span style={{ minWidth: 150 }}><strong>{s.station}</strong> <span className="small muted">· {s.items} item{s.items === 1 ? "" : "s"}</span></span>
          <input type="hidden" name="station" value={s.station} />
          <select name="count" defaultValue={s.count} style={{ width: "auto" }}>
            <option value={s.count >= s.items ? s.count : 0}>Every item</option>
            {Array.from({ length: s.items - 1 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} each check</option>)}
          </select>
        </label>
      ))}
    </ActionForm>
  );
}

export function SignoffForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} submitLabel="Sign off this log" className="card stack no-print">
      <p className="small muted">Manager review: check the readings and corrective actions above, then sign.</p>
      <div className="grid2">
        <label className="field">Manager initials<input name="initials" maxLength={8} required autoComplete="off" /></label>
        <label className="field">Note (optional)<input name="note" placeholder="Reviewed, walk-in serviced at 2 PM" /></label>
      </div>
    </ActionForm>
  );
}
