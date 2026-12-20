"use client";
import { Fragment, startTransition, useActionState, useState } from "react";
import { TEMP_DEFAULTS, TEMP_ROUNDS, tempInRange } from "@/domain/ops";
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
  active: boolean;
}

/** What was already logged for an item in the selected check. */
export interface Logged {
  tempF: string;
  inRange: boolean;
  correctiveAction: string | null;
  initials: string | null;
  time: string;
}

function ReadingRow({ cp, logged }: { cp: Checkpoint; logged?: Logged }) {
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
            Logged {Number(logged.tempF)}°F at {logged.time}{logged.initials ? ` by ${logged.initials}` : ""}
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
          placeholder={logged ? "re-temp" : "°F"}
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
export function ReadingsForm({ action, checkpoints, round, logged }: { action: Action; checkpoints: Checkpoint[]; round: number; logged: Record<string, Logged> }) {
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
      <p className="small muted">Walk the line in order and enter each temp. Green is good. Red is out of temp and needs a corrective action. Leave an item blank to skip it.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Temp °F</th><th>Status</th><th>Corrective action</th></tr></thead>
          <tbody key={`${round}-${saves}`}>
            {checkpoints.map((cp, i) => (
              <Fragment key={cp.id}>
                {cp.station && cp.station !== checkpoints[i - 1]?.station && (
                  <tr><th colSpan={4} style={{ position: "static", background: "#eef2fb" }}>{cp.station}</th></tr>
                )}
                <ReadingRow cp={cp} logged={logged[cp.id]} />
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <label className="field" style={{ maxWidth: 160 }}>Your initials<input name="initials" maxLength={8} autoComplete="off" required /></label>
      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{pending ? "Saving…" : `Save ${TEMP_ROUNDS.find((r) => r.round === round)?.label ?? ""} check`}</button>
    </form>
  );
}

export function CheckpointForm({ action, initial }: { action: Action; initial?: Checkpoint }) {
  const [kind, setKind] = useState(initial?.kind ?? "cold_hold");
  const [minF, setMin] = useState(initial?.minF ? String(Number(initial.minF)) : TEMP_DEFAULTS.cold_hold.min ?? "");
  const [maxF, setMax] = useState(initial?.maxF ? String(Number(initial.maxF)) : TEMP_DEFAULTS.cold_hold.max ?? "");
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add item"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Item to temp<input name="name" defaultValue={initial?.name} placeholder="Sliced tomatoes" required /></label>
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
      <label className="field">Instructions (optional)<input name="instructions" defaultValue={initial?.instructions ?? ""} placeholder="Probe the center of the pan" /></label>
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
        Add several items at once, one per line, in line order
        <textarea name="lines" rows={6} required placeholder={"Walk-in cooler\nFinish table: Sliced tomatoes\nFinish table: Avocado\nSoup well: Tomato basil"} />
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
