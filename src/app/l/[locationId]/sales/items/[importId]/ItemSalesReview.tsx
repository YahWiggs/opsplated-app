"use client";
import { useState, useTransition } from "react";
import { approveItemSalesAction, createMenuItemsAction, ignoreNamesAction, mapNameAction, rejectItemSalesAction } from "../actions";

export interface NameRow {
  alias: string;
  rawName: string;
  quantity: number;
  netSales: number | null;
  /** Running share of net sales down the list (sorted by sales), 0-100. */
  runningPct: number | null;
  target: string | null;
  label: string | null;
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export function NameMapper({ locationId, rows, options, canMap }: { locationId: string; rows: NameRow[]; options: { value: string; label: string }[]; canMap: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const shown = onlyUnlinked ? rows.filter((r) => !r.target) : rows;
  const unlinked = rows.filter((r) => !r.target);
  const zero = unlinked.filter((r) => r.netSales === 0);
  const picked = rows.filter((r) => selected.has(r.alias));

  const run = (fn: () => Promise<{ ok: boolean; message?: string } | null>) =>
    start(async () => {
      const res = await fn();
      if (res && !res.ok) setErr(res.message ?? "Something went wrong.");
      else {
        setErr(null);
        setSelected(new Set());
      }
    });
  const toggle = (alias: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(alias);
      else n.delete(alias);
      return n;
    });

  return (
    <div className="stack">
      {canMap && (
        <div className="row" style={{ flexWrap: "wrap" }}>
          <label className="check small"><input type="checkbox" checked={onlyUnlinked} onChange={(e) => setOnlyUnlinked(e.target.checked)} /> Only show not linked</label>
          <button type="button" className="btn secondary small" disabled={!unlinked.length} onClick={() => setSelected(new Set(unlinked.map((r) => r.alias)))}>Select all not linked ({unlinked.length})</button>
          <button type="button" className="btn secondary small" disabled={!zero.length} onClick={() => setSelected(new Set(zero.map((r) => r.alias)))}>Select $0 not linked ({zero.length})</button>
          {selected.size > 0 && (
            <>
              <span className="small">{selected.size} selected</span>
              <button type="button" className="btn small" disabled={pending} onClick={() => run(() => createMenuItemsAction(locationId, picked.map((r) => r.rawName)))}>
                Create menu items
              </button>
              <button type="button" className="btn secondary small" disabled={pending} onClick={() => run(() => ignoreNamesAction(locationId, picked.map((r) => r.rawName)))}>
                Mark Not food
              </button>
              <button type="button" className="btn secondary small" onClick={() => setSelected(new Set())}>Clear</button>
            </>
          )}
        </div>
      )}
      {canMap && (
        <p className="small muted">
          Sorted by sales. &quot;Create menu items&quot; makes one per selected name and links it; add each one&apos;s recipe on the Recipes page. A $0 line can still use food (e.g. a drink included in a meal), so check before marking it Not food.
        </p>
      )}
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              {canMap && <th style={{ width: 32 }}><span className="sr-only">Select</span></th>}
              <th>POS name</th><th className="num">Qty</th><th className="num">Net sales</th><th className="num" title="Share of sales from this row and every row above it">Running %</th><th>Counts as</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.alias}>
                {canMap && (
                  <td><input type="checkbox" aria-label={`Select ${r.rawName}`} checked={selected.has(r.alias)} onChange={(e) => toggle(r.alias, e.target.checked)} /></td>
                )}
                <td>{r.rawName}</td>
                <td className="num">{r.quantity.toLocaleString("en-US")}</td>
                <td className="num">{r.netSales === null ? "—" : money(r.netSales)}</td>
                <td className="num small muted">{r.runningPct === null ? "—" : `${r.runningPct.toFixed(1)}%`}</td>
                <td>
                  {canMap ? (
                    <TargetPicker
                      row={r}
                      options={options}
                      disabled={pending}
                      onPick={(v) => {
                        if (v === "create:") run(() => createMenuItemsAction(locationId, [r.rawName]));
                        else run(() => mapNameAction(locationId, r.rawName, v));
                      }}
                    />
                  ) : (r.label ?? <span className="pill warn">Not linked</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {err && <p className="notice bad" role="alert">{err}</p>}
    </div>
  );
}

/**
 * The full option list (every menu item and modifier) is only rendered for the row
 * being edited. Rendering it on every row made long product mixes slow.
 */
function TargetPicker({ row, options, disabled, onPick }: { row: NameRow; options: { value: string; label: string }[]; disabled: boolean; onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        className={`btn secondary small${row.target ? "" : " warn"}`}
        style={{ borderColor: row.target ? undefined : "var(--warn)", textAlign: "left", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        aria-label={`Change what ${row.rawName} counts as`}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {row.label ?? "Not linked"} ▾
      </button>
    );
  }
  return (
    <select
      autoFocus
      aria-label={`Map ${row.rawName}`}
      defaultValue={row.target ?? ""}
      disabled={disabled}
      onBlur={() => setOpen(false)}
      onChange={(e) => {
        const v = e.target.value;
        setOpen(false);
        if (v) onPick(v);
      }}
      style={{ borderColor: row.target ? undefined : "var(--warn)" }}
    >
      <option value="">Not linked</option>
      {!row.target && <option value="create:">+ Create menu item &quot;{row.rawName}&quot;</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function ItemSalesActions({ locationId, id, version, overlaps }: { locationId: string; id: string; version: number; overlaps: string[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  return (
    <div className="card stack">
      {overlaps.length > 0 && (
        <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace the approved item sales for {overlaps.join(", ")}</label>
      )}
      <div className="row">
        <button className="btn" disabled={pending || (overlaps.length > 0 && !replace)} onClick={() => start(async () => {
          const r = await approveItemSalesAction(locationId, id, version, replace);
          if (r && !r.ok) setMsg(r.message);
        })}>Approve</button>
        <button className="btn secondary" disabled={pending} onClick={() => start(async () => {
          const r = await rejectItemSalesAction(locationId, id);
          if (r && !r.ok) setMsg(r.message);
        })}>Reject</button>
      </div>
      {msg && <p className="notice bad" role="alert">{msg}</p>}
    </div>
  );
}
