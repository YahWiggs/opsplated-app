"use client";
import { useState } from "react";
import type { KitchenResult } from "../../actions";
import { ActionForm } from "../../ui";

export interface PickItem {
  key: string;
  name: string;
  group: string;
  unit: string;
  shown: boolean;
  /** Counted on a prep sheet in the last two weeks. */
  counted: boolean;
}

/** Tick the everyday items every new prep sheet starts with. */
export function ItemsForm({ action, items }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; items: PickItem[] }) {
  const [on, setOn] = useState(() => new Set(items.filter((i) => i.shown).map((i) => i.key)));
  const [filter, setFilter] = useState("");
  const [onlyOn, setOnlyOn] = useState(false);
  const q = filter.trim().toLowerCase();
  const groups = [...new Set(items.map((i) => i.group))];
  const set = (keys: string[], value: boolean) =>
    setOn((prev) => {
      const next = new Set(prev);
      for (const k of keys) if (value) next.add(k);
      else next.delete(k);
      return next;
    });
  const counted = items.filter((i) => i.counted).map((i) => i.key);
  const visible = (i: PickItem) => (!q || i.name.toLowerCase().includes(q)) && (!onlyOn || on.has(i.key));
  return (
    <ActionForm action={action} submitLabel="Save everyday items" className="stack">
      <div className="row">
        <input type="search" placeholder="Find an item" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find an item" style={{ maxWidth: 320 }} />
        <label className="check"><input type="checkbox" checked={onlyOn} onChange={(e) => setOnlyOn(e.target.checked)} /> Only show ticked items</label>
        <span className="small muted">{on.size} of {items.length} ticked</span>
      </div>
      <div className="row">
        {counted.length > 0 && (
          <button type="button" className="btn small secondary" onClick={() => setOn(new Set(counted))}>Tick only the {counted.length} counted in the last 2 weeks</button>
        )}
        <button type="button" className="btn small secondary" onClick={() => setOn(new Set())}>Untick everything</button>
      </div>
      {groups.map((g) => {
        const inGroup = items.filter((i) => i.group === g);
        const shown = inGroup.filter(visible);
        if (!shown.length) return null;
        return (
          <div key={g} className="card stack">
            <div className="spread">
              <h2 style={{ margin: 0 }}>{g} <span className="small muted">{inGroup.filter((i) => on.has(i.key)).length} of {inGroup.length}</span></h2>
              <div className="row">
                <button type="button" className="btn small secondary" onClick={() => set(shown.map((i) => i.key), true)}>Add all</button>
                <button type="button" className="btn small secondary" onClick={() => set(shown.map((i) => i.key), false)}>Remove all</button>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "6px 16px" }}>
              {shown.map((i) => (
                <label key={i.key} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                  <input type="checkbox" style={{ width: "auto", minHeight: 0, flex: "none" }} checked={on.has(i.key)} onChange={(e) => set([i.key], e.target.checked)} />
                  <span>{i.name} <span className="small muted">({i.unit})</span></span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
      {items.map((i) => <input key={i.key} type="hidden" name="listed" value={i.key} />)}
      {[...on].map((k) => <input key={k} type="hidden" name="shown" value={k} />)}
    </ActionForm>
  );
}
