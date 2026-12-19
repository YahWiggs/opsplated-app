"use client";
import { useState } from "react";
import { TEMP_DEFAULTS, tempInRange } from "@/domain/ops";
import type { KitchenResult } from "../actions";
import { rangeLabel } from "../labels";
import { ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;

export interface Checkpoint {
  id: string;
  name: string;
  kind: string;
  minF: string | null;
  maxF: string | null;
  active: boolean;
}

function ReadingRow({ cp }: { cp: Checkpoint }) {
  const [v, setV] = useState("");
  const num = v.trim() !== "" && !Number.isNaN(Number(v));
  const bad = num && !tempInRange(v, cp.minF, cp.maxF);
  return (
    <tr className={bad ? "flag-error" : undefined}>
      <td>
        <strong>{cp.name}</strong>
        <div className="small muted">{rangeLabel(cp.minF, cp.maxF)}</div>
        <input type="hidden" name="checkpointId" value={cp.id} />
      </td>
      <td style={{ width: 120 }}>
        <input className="cell num" name="tempF" inputMode="decimal" aria-label={`${cp.name} temperature °F`} value={v} onChange={(e) => setV(e.target.value)} placeholder="°F" />
      </td>
      <td>
        {bad ? (
          <input key="action" name="correctiveAction" aria-label={`${cp.name} corrective action`} placeholder="Out of range: what did you do?" required />
        ) : (
          <input key="none" type="hidden" name="correctiveAction" defaultValue="" />
        )}
        {num && !bad && <span className="pill ok">OK</span>}
      </td>
    </tr>
  );
}

export function ReadingsForm({ action, checkpoints }: { action: Action; checkpoints: Checkpoint[] }) {
  return (
    <ActionForm action={action} submitLabel="Log temps" resetOnSuccess>
      <p className="small muted">Fill in what you checked; leave the rest blank. Anything out of range needs a corrective action.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Check</th><th className="num">Temp</th><th>Status / action</th></tr></thead>
          <tbody>{checkpoints.map((cp) => <ReadingRow key={cp.id} cp={cp} />)}</tbody>
        </table>
      </div>
      <label className="field" style={{ maxWidth: 160 }}>Your initials<input name="initials" maxLength={8} autoComplete="off" /></label>
    </ActionForm>
  );
}

export function CheckpointForm({ action, initial }: { action: Action; initial?: Checkpoint }) {
  const [kind, setKind] = useState(initial?.kind ?? "cold_hold");
  const [minF, setMin] = useState(initial?.minF ? String(Number(initial.minF)) : TEMP_DEFAULTS.cold_hold.min ?? "");
  const [maxF, setMax] = useState(initial?.maxF ? String(Number(initial.maxF)) : TEMP_DEFAULTS.cold_hold.max ?? "");
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add checkpoint"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Name<input name="name" defaultValue={initial?.name} placeholder="Walk-in cooler" required /></label>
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
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (shown on the log)</label>}
    </ActionForm>
  );
}
