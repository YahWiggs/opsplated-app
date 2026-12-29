"use client";
import { useState } from "react";
import type { KitchenResult } from "../../actions";
import { ActionButton, ActionForm } from "../../ui";

interface Item {
  key: string;
  name: string;
  group: string;
  unit: string;
}

interface Extra {
  id: string;
  date: string;
  name: string;
  unit: string;
  quantity: string;
  note: string | null;
}

const addDay = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export function ExtrasForm({ action, items, today }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; items: Item[]; today: string }) {
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Item | null>(null);
  const q = filter.trim().toLowerCase();
  const matches = q ? items.filter((i) => i.name.toLowerCase().includes(q)).slice(0, 30) : [];
  return (
    <ActionForm action={action} submitLabel="Add extra" resetOnSuccess className="card stack">
      <h2 style={{ margin: 0 }}>Add an extra</h2>
      <div className="grid2">
        <label className="field">Day<input type="date" name="date" defaultValue={addDay(today, 1)} min={today} max={addDay(today, 90)} required /></label>
        <label className="field">What it&apos;s for (optional)<input name="note" maxLength={80} placeholder="Catering: Smith office" /></label>
      </div>
      <label className="field">
        Item
        <input type="search" placeholder="Find an item, like sourdough small" value={picked ? picked.name : filter} onChange={(e) => { setPicked(null); setFilter(e.target.value); }} aria-label="Find an item" />
      </label>
      <input type="hidden" name="nodeKey" value={picked?.key ?? ""} />
      {!picked && matches.length > 0 && (
        <div className="row" style={{ flexWrap: "wrap" }}>
          {matches.map((m) => (
            <button key={m.key} type="button" className="btn small secondary" onClick={() => setPicked(m)}>{m.name}</button>
          ))}
        </div>
      )}
      <label className="field" style={{ maxWidth: 240 }}>Extra amount{picked ? ` (${picked.unit})` : ""}<input className="num" name="quantity" inputMode="decimal" required /></label>
    </ActionForm>
  );
}

export function ExtrasList({ extras, remove }: { extras: Extra[]; remove: (id: string) => Promise<KitchenResult> }) {
  return (
    <div className="card stack">
      <h2 style={{ margin: 0 }}>Coming up</h2>
      {extras.length ? (
        <table>
          <thead>
            <tr><th>Day</th><th>Item</th><th className="num">Extra</th><th>For</th><th /></tr>
          </thead>
          <tbody>
            {extras.map((e) => (
              <tr key={e.id}>
                <td>{dayLabel(e.date)}</td>
                <td>{e.name}</td>
                <td className="num">+{Number(e.quantity)} <span className="small muted">{e.unit}</span></td>
                <td className="small">{e.note ?? ""}</td>
                <td><ActionButton run={() => remove(e.id)} label="Remove" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">No extras coming up.</p>
      )}
    </div>
  );
}
