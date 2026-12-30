"use client";
import { useOptimistic, useState, useTransition } from "react";
import type { ExtraItem, KitchenResult } from "../actions";
import { ActionButton, ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
const fmt = (v: string | null) => (v === null ? "" : String(Number(Number(v).toFixed(2))));

export interface SheetLine {
  id: string;
  name: string;
  group: string;
  unit: string;
  whole: boolean;
  need: string;
  basis: string | null;
  onHand: string | null;
  toMake: string | null;
  made: boolean;
  /** Only on this day's sheet, not an everyday item. */
  added: boolean;
}

function groups<T extends { group: string }>(lines: T[]) {
  const out: { group: string; lines: T[] }[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last?.group === l.group) last.lines.push(l);
    else out.push({ group: l.group, lines: [l] });
  }
  return out;
}

type Remove = (lineId: string) => Promise<KitchenResult>;

function CountRow({ l, hidden, remove }: { l: SheetLine; hidden: boolean; remove: Remove }) {
  const [v, setV] = useState(fmt(l.onHand));
  const n = v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v);
  const short = n !== null && n < Number(l.need);
  return (
    <tr className={short ? "flag-warn" : undefined} hidden={hidden}>
      <td>
        <strong>{l.name}</strong>
        {l.added && (
          <div className="row" style={{ gap: 6 }}>
            <span className="pill">Just this day</span>
            <ActionButton run={() => remove(l.id)} label="Remove" />
          </div>
        )}
        {l.basis && <div className="small muted">{l.basis}</div>}
        <input type="hidden" name="lineId" value={l.id} />
      </td>
      <td className="num">{fmt(l.need)}</td>
      <td style={{ width: 110 }}>
        <input className="cell num" name="onHand" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} aria-label={`${l.name} on hand`} />
      </td>
      <td className="small">{l.unit}</td>
    </tr>
  );
}

/** Step 1: every item with its need; enter what you have. Blank rows are skipped. */
export function CountForm({ action, remove, lines, coverLabel, breadNote }: { action: Action; remove: Remove; lines: SheetLine[]; coverLabel: string; breadNote: string | null }) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  return (
    <ActionForm action={action} submitLabel="Continue" className="stack">
      {lines.length > 8 && <input type="search" placeholder="Find an item" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find an item" style={{ maxWidth: 320 }} />}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">{breadNote ? "Need" : `Need by ${coverLabel}`}</th><th className="num">On hand</th><th>Unit</th></tr></thead>
          {groups(lines).map((g) => (
            <tbody key={g.group}>
              <tr><th colSpan={4} style={{ position: "static" }}>{g.group}{g.group === "Bread" && breadNote && ` · ${breadNote}`}</th></tr>
              {g.lines.map((l) => <CountRow key={l.id} l={l} hidden={!!q && !l.name.toLowerCase().includes(q)} remove={remove} />)}
            </tbody>
          ))}
        </table>
      </div>
      <label className="field" style={{ maxWidth: 160 }}>Your initials<input name="initials" maxLength={8} autoComplete="off" /></label>
    </ActionForm>
  );
}

/** For bread only: make enough to get through the baker's day off. */
export function BakerOffSwitch({ action, on, label, detail }: { action: (on: boolean) => Promise<KitchenResult>; on: boolean; label: string; detail: string }) {
  const [shown, setShown] = useOptimistic(on);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const flip = (next: boolean) =>
    start(async () => {
      setShown(next);
      const r = await action(next);
      setError(r && !r.ok ? r.message : null);
    });
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <label className="switch">
        <input type="checkbox" role="switch" checked={shown} disabled={pending} onChange={(e) => flip(e.target.checked)} />
        <span><strong>{label}</strong><span className="small muted" style={{ display: "block" }}>{pending ? "Updating bread…" : detail}</span></span>
      </label>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </div>
  );
}

/** Add items to this day's sheet only. Opens on demand and keeps any counts being typed. */
export function AddItems({ load, add }: { load: () => Promise<{ items: ExtraItem[] } | { error: string }>; add: (keys: string[]) => Promise<KitchenResult> }) {
  const [items, setItems] = useState<ExtraItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [res, setRes] = useState<KitchenResult>(null);
  const [pending, start] = useTransition();
  const close = () => {
    setItems(null);
    setPicked(new Set());
    setFilter("");
  };
  const open = () =>
    start(async () => {
      setRes(null);
      const r = await load();
      if ("error" in r) setRes({ ok: false, message: r.error });
      else setItems(r.items);
    });
  const save = () =>
    start(async () => {
      const r = await add([...picked]);
      setRes(r);
      if (r?.ok) close();
    });
  const toggle = (key: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const q = filter.trim().toLowerCase();
  const shown = (items ?? []).filter((i) => !q || i.name.toLowerCase().includes(q));
  const message = res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>;
  if (!items)
    return (
      <div className="stack">
        {message}
        <button type="button" className="btn secondary" disabled={pending} onClick={open} style={{ justifySelf: "start" }}>{pending ? "Loading…" : "+ Add items for this day"}</button>
      </div>
    );
  return (
    <div className="card stack">
      <div className="spread">
        <h2 style={{ margin: 0 }}>Add items for this day</h2>
        <button type="button" className="btn small secondary" onClick={close}>Close</button>
      </div>
      <p className="small muted">These go on this day&apos;s sheet only. The everyday sheet stays the same.</p>
      <input type="search" placeholder="Find an item" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find an item to add" style={{ maxWidth: 320 }} />
      <div style={{ maxHeight: 320, overflowY: "auto" }} className="stack">
        {groups(shown).map((g) => (
          <div key={g.group}>
            <strong className="small">{g.group}</strong>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "6px 16px" }}>
              {g.lines.map((i) => (
                <label key={i.key} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32, cursor: "pointer" }}>
                  <input type="checkbox" style={{ width: "auto", minHeight: 0, flex: "none" }} checked={picked.has(i.key)} onChange={() => toggle(i.key)} />
                  <span>{i.name} <span className="small muted">({i.unit})</span></span>
                </label>
              ))}
            </div>
          </div>
        ))}
        {!shown.length && <p className="small muted">{q ? "No match." : "Everything is already on this sheet."}</p>}
      </div>
      {message}
      <button type="button" className="btn" disabled={pending || !picked.size} onClick={save} style={{ justifySelf: "start" }}>
        {pending ? "Adding…" : picked.size ? `Add ${picked.size} item${picked.size === 1 ? "" : "s"}` : "Add items"}
      </button>
    </div>
  );
}

/** Step 2: what to make, for the items that were counted. */
export function ResultsForm({ action, lines, breadNote }: { action: Action; lines: SheetLine[]; breadNote: string | null }) {
  return (
    <ActionForm action={action} submitLabel="Save" className="stack">
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Need</th><th className="num">On hand</th><th className="num">Make</th><th>Made</th></tr></thead>
          {groups(lines).map((g) => (
            <tbody key={g.group}>
              <tr><th colSpan={5} style={{ position: "static" }}>{g.group}{g.group === "Bread" && breadNote && ` · ${breadNote}`}</th></tr>
              {g.lines.map((l) => {
                const make = Number(l.toMake ?? 0);
                return (
                  <tr key={l.id} className={make > 0 && !l.made ? "flag-warn" : undefined}>
                    <td><strong style={l.made ? { textDecoration: "line-through" } : undefined}>{l.name}</strong></td>
                    <td className="num">{fmt(l.need)} {l.unit}</td>
                    <td className="num">{fmt(l.onHand)} {l.unit}</td>
                    <td className="num"><strong>{make > 0 ? `${fmt(l.toMake)} ${l.unit}` : "Enough"}</strong></td>
                    <td>{make > 0 && <label className="check"><input type="checkbox" name="made" value={l.id} defaultChecked={l.made} /> Made</label>}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </ActionForm>
  );
}

export interface PrepSettingsValues {
  countAt: string;
  coverUntil: string;
  coverShare: number;
  cushionPct: number;
}

export function PrepSettingsForm({ action, initial }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; initial: PrepSettingsValues }) {
  return (
    <ActionForm action={action} submitLabel="Save estimate settings" className="card stack">
      <div className="grid2">
        <label className="field">
          When you count and prep
          <select name="countAt" defaultValue={initial.countAt}>
            <option value="open">Morning, before open</option>
            <option value="after_lunch">After lunch</option>
            <option value="close">At close</option>
          </select>
        </label>
        <label className="field">Prep has to last until (next day)<input type="time" name="coverUntil" defaultValue={initial.coverUntil} required /></label>
        <label className="field">Share of a day&apos;s sales done by then (%)<input className="num" name="coverShare" inputMode="numeric" defaultValue={initial.coverShare} required /></label>
        <label className="field">Extra cushion (%)<input className="num" name="cushionPct" inputMode="numeric" defaultValue={initial.cushionPct} required /></label>
      </div>
      <p className="small muted">Morning covers all of today plus tomorrow until the cover time. After lunch covers the rest of today plus tomorrow until then. At close covers only tomorrow until then.</p>
    </ActionForm>
  );
}
