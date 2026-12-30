"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { showQty } from "@/lib/units";
import type { IngredientUnits } from "@/domain/inventory/units";
import { caseLabel, packWords, withCaseUnits, type CasePack } from "@/domain/inventory/casePack";
import { totalCount } from "@/domain/inventory/ledger";
import { approveCountAction, saveCountAction, voidCountAction } from "../../actions";

export interface SheetLine {
  ingredientId: string;
  name: string;
  storageArea: string | null;
  units: IngredientUnits & { displayUnit: string | null };
  unitChoices: string[];
  caseSizeBase: string | null;
  /** What is in one case (inner bags, cans...), from the supplier's invoices. */
  pack: CasePack | null;
  cases: string | null;
  partialQuantity: string | null;
  partialUnit: string | null;
  tare: string | null;
  manualUnitCost: string | null;
  status: "missing" | "counted";
  quantityBase: string | null;
  previous: string | null;
}

type Entry = { cases: string; partialQuantity: string; partialUnit: string; tare: string; manualUnitCost: string };
type Summary = { complete: boolean; totalValue: string; missingCount: { id: string; name: string }[]; missingCost: { id: string; name: string }[] };

function safeTotal(...args: Parameters<typeof totalCount>) {
  try {
    return totalCount(...args);
  } catch {
    return null; // half-typed number
  }
}

const n = (v: string | null) => (v === null ? "" : String(Number(v)));

export function CountSheet({ locationId, sessionId, version, type, lines, canApprove, viewOnly }: {
  locationId: string;
  sessionId: string;
  version: number;
  type: "opening" | "full" | "spot";
  lines: SheetLine[];
  canApprove: boolean;
  /** Viewing as someone else: keep no draft on this device, or it would turn up in the viewer's own count. */
  viewOnly?: boolean;
}) {
  const storageKey = `opsplated:count:${sessionId}`;
  const initial = useMemo(
    () => Object.fromEntries(lines.map((l) => [l.ingredientId, { cases: n(l.cases), partialQuantity: n(l.partialQuantity), partialUnit: l.partialUnit ?? l.pack?.innerName ?? l.units.displayUnit ?? l.units.baseUnit, tare: n(l.tare), manualUnitCost: n(l.manualUnitCost) }])) as Record<string, Entry>,
    [lines],
  );
  const [entries, setEntries] = useState<Record<string, Entry>>(initial);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [restored, setRestored] = useState(false);
  const [area, setArea] = useState<string>("all");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad" | "warn"; text: string } | null>(null);
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [voidReason, setVoidReason] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Offline-friendly draft: unsaved entries live on this device until they reach the server.
  useEffect(() => {
    if (viewOnly) return;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { entries: Record<string, Entry>; dirty: string[] };
      if (saved.dirty?.length) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setEntries((e) => ({ ...e, ...Object.fromEntries(saved.dirty.filter((id) => saved.entries[id]).map((id) => [id, saved.entries[id]])) }));
        setDirty(new Set(saved.dirty));
        setRestored(true);
      }
    } catch {
      /* ignore corrupt drafts */
    }
  }, [storageKey, viewOnly]);

  function update(id: string, patch: Partial<Entry>) {
    const next = { ...entries, [id]: { ...entries[id], ...patch } };
    const d = new Set(dirty).add(id);
    setEntries(next);
    setDirty(d);
    if (viewOnly) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ entries: next, dirty: [...d] }));
    } catch {
      /* storage full or blocked */
    }
  }

  async function save(): Promise<boolean> {
    if (viewOnly) {
      setMessage({ tone: "warn", text: "Nothing was saved. This view is look-only." });
      return false;
    }
    const ids = [...dirty];
    if (!ids.length) return true;
    try {
      const r = await saveCountAction(locationId, sessionId, ids.map((id) => ({ ingredientId: id, ...entries[id] })));
      if (!r) return false;
      if (!r.ok) {
        const errs = (r.details as { ingredientId: string; error: string }[] | undefined) ?? [];
        setLineErrors(Object.fromEntries(errs.map((e) => [e.ingredientId, e.error])));
        const failed = new Set(errs.map((e) => e.ingredientId));
        const left = new Set(ids.filter((id) => failed.has(id)));
        setDirty(left);
        localStorage.setItem(storageKey, JSON.stringify({ entries, dirty: [...left] }));
        setMessage({ tone: "bad", text: r.message });
        return false;
      }
      setLineErrors({});
      setDirty(new Set());
      localStorage.removeItem(storageKey);
      setRestored(false);
      setMessage({ tone: "ok", text: r.message ?? "Saved." });
      return true;
    } catch {
      setMessage({ tone: "warn", text: "No connection. Your entries are kept on this device. Save again when you are back online." });
      return false;
    }
  }

  const areas = [...new Set(lines.map((l) => l.storageArea || "No storage area"))];
  const isCounted = (l: SheetLine) => {
    const e = entries[l.ingredientId];
    return e.cases.trim() !== "" || e.partialQuantity.trim() !== "";
  };
  const missing = lines.filter((l) => !isCounted(l));
  const shown = lines.filter((l) => (area === "all" || (l.storageArea || "No storage area") === area) && (!onlyMissing || !isCounted(l)));

  return (
    <div className="stack">
      {restored && <p className="notice info">Unsaved entries from this device were restored. Save to send them.</p>}
      <div className="row" role="group" aria-label="Storage area">
        <button type="button" className={`btn small ${area === "all" ? "" : "secondary"}`} onClick={() => setArea("all")}>All</button>
        {areas.map((a) => <button type="button" key={a} className={`btn small ${area === a ? "" : "secondary"}`} onClick={() => setArea(a)}>{a}</button>)}
      </div>
      <div className="spread">
        <span className="small"><b>{lines.length - missing.length}</b> of {lines.length} counted{missing.length ? ` · ${missing.length} not counted` : ""}</span>
        <label className="check small"><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Show only not counted</label>
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {shown.map((l) => {
          const e = entries[l.ingredientId];
          const err = lineErrors[l.ingredientId];
          const inner = l.pack?.innerName ?? null;
          const hint = l.caseSizeBase
            ? `${caseLabel(l.pack) ?? "1 case"} = ${showQty(l.caseSizeBase, l.units, 1)}${inner ? ` · count unopened ${inner}s instead of weighing` : ""}`
            : null;
          const live = isCounted(l)
            ? safeTotal({ cases: e.cases.trim() || null, caseSizeBase: l.caseSizeBase, partialQuantity: e.partialQuantity.trim() || null, partialUnit: e.partialUnit, tare: e.tare.trim() || null }, withCaseUnits(l.units, l.pack))
            : null;
          const prevPacks = l.previous ? packWords(l.previous, l.pack) : null;
          return (
            <div key={l.ingredientId} className="card" style={{ padding: 12, borderColor: err ? "var(--bad)" : undefined }}>
              <div className="spread" style={{ alignItems: "baseline" }}>
                <b>{l.name}</b>
                <span className="small muted">
                  {isCounted(l) ? "" : "Not counted · "}
                  {l.previous ? `Last count ${showQty(l.previous, l.units)}${prevPacks ? ` (${prevPacks})` : ""}` : "First count"}
                </span>
              </div>
              {hint && <p className="small muted" style={{ margin: "2px 0 0", opacity: 0.75 }}>{hint}</p>}
              <div className="row" style={{ alignItems: "end", marginTop: 6 }}>
                {l.caseSizeBase && (
                  <label className="field" style={{ width: 140 }}>
                    Full cases
                    <input inputMode="decimal" value={e.cases} placeholder="unopened" onChange={(ev) => update(l.ingredientId, { cases: ev.target.value })} aria-label={`${l.name} full cases`} />
                  </label>
                )}
                <label className="field" style={{ width: 120 }}>
                  {l.caseSizeBase ? (inner ? "Plus open case" : "Plus loose") : "Amount"}
                  <input inputMode="decimal" value={e.partialQuantity} placeholder={inner ? `${inner}s` : undefined} onChange={(ev) => update(l.ingredientId, { partialQuantity: ev.target.value })} aria-label={`${l.name} amount`} />
                </label>
                <label className="field" style={{ width: 100 }}>
                  Unit
                  <select value={e.partialUnit} onChange={(ev) => update(l.ingredientId, { partialUnit: ev.target.value })} aria-label={`${l.name} unit`}>
                    {l.unitChoices.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </label>
                {l.units.baseUnit === "g" && (
                  <label className="field" style={{ width: 100 }}>
                    Container
                    <input inputMode="decimal" value={e.tare} placeholder="tare" onChange={(ev) => update(l.ingredientId, { tare: ev.target.value })} aria-label={`${l.name} container weight`} />
                  </label>
                )}
                {type === "opening" && (
                  <label className="field" style={{ width: 130 }}>
                    Cost per {l.units.displayUnit ?? l.units.baseUnit}
                    <input inputMode="decimal" value={e.manualUnitCost} placeholder="if no invoice" onChange={(ev) => update(l.ingredientId, { manualUnitCost: ev.target.value })} aria-label={`${l.name} cost`} />
                  </label>
                )}
                <button type="button" className="btn secondary small" onClick={() => update(l.ingredientId, { cases: "", partialQuantity: "0" })}>None on hand</button>
              </div>
              {live?.status === "counted" && (l.caseSizeBase || e.partialUnit !== (l.units.displayUnit ?? l.units.baseUnit)) && (
                <p className="small muted" style={{ margin: "6px 0 0", opacity: 0.75 }}>= {showQty(live.quantity.toString(), l.units)}</p>
              )}
              {err && <p className="small" style={{ color: "var(--bad)", margin: "6px 0 0" }}>{err}</p>}
            </div>
          );
        })}
      </div>
      {message && <p className={`notice ${message.tone}`} role="status">{message.text}</p>}
      <div className="row savebar">
        <button className="btn" disabled={pending || dirty.size === 0} onClick={() => start(async () => { await save(); })}>
          {dirty.size ? `Save ${dirty.size} change${dirty.size === 1 ? "" : "s"}` : "All saved"}
        </button>
        {canApprove && (
          <button
            className="btn secondary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                if (!(await save())) return;
                const r = await approveCountAction(locationId, sessionId, version);
                if (r?.ok) setSummary(r.data as Summary);
                else if (r) setMessage({ tone: "bad", text: r.message });
              })
            }
          >
            Approve count{missing.length && type !== "spot" ? ` (${missing.length} not counted)` : ""}
          </button>
        )}
        {canApprove && voidReason === null && <button className="btn danger small" onClick={() => setVoidReason("")}>Discard</button>}
      </div>
      {voidReason !== null && (
        <div className="card row" style={{ alignItems: "end" }}>
          <label className="field" style={{ flex: 1 }}>Why discard this count?<input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} /></label>
          <button className="btn danger small" disabled={pending} onClick={() => start(async () => {
            const r = await voidCountAction(locationId, sessionId, voidReason);
            if (r && !r.ok) setMessage({ tone: "bad", text: r.message });
          })}>Discard count</button>
          <button className="btn secondary small" onClick={() => setVoidReason(null)}>Keep</button>
        </div>
      )}
      {summary && (
        <div className={`notice ${summary.complete ? "ok" : "warn"}`} role="status">
          Approved. Value {Number(summary.totalValue).toLocaleString("en-US", { style: "currency", currency: "USD" })}.
          {type !== "spot" && (summary.complete ? " This is a complete count and can be used for actual food cost." : " Not complete, so it cannot be used for actual food cost.")}
          {summary.missingCount.length > 0 && <> Not counted: {summary.missingCount.map((m) => m.name).join(", ")}.</>}
          {summary.missingCost.length > 0 && <> No cost yet: {summary.missingCost.map((m) => m.name).join(", ")}.</>}
        </div>
      )}
    </div>
  );
}
