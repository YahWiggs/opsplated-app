"use client";
import { useState } from "react";
import { orderNeeded } from "@/domain/ops";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
const n = (v: string | null) => (v === null ? "" : String(Number(v)));

export interface OrderRow {
  id: string;
  name: string;
  vendor: string | null;
  unit: string;
  storageArea: string | null;
  par: string;
  onHand: string | null;
  orderQty: string | null;
}

function Row({ r }: { r: OrderRow }) {
  const [onHand, setOnHand] = useState(n(r.onHand));
  const valid = onHand.trim() !== "" && !Number.isNaN(Number(onHand));
  const suggested = valid ? orderNeeded(r.par, onHand) : null;
  return (
    <tr className={suggested?.gt(0) ? "flag-warn" : undefined}>
      <td>
        <strong>{r.name}</strong>
        {r.storageArea && <div className="small muted">{r.storageArea}</div>}
        <input type="hidden" name="itemId" value={r.id} />
      </td>
      <td className="num">{Number(r.par)} {r.unit}</td>
      <td style={{ width: 110 }}><input className="cell num" name="onHand" inputMode="decimal" value={onHand} onChange={(e) => setOnHand(e.target.value)} aria-label={`${r.name} on hand`} /></td>
      <td className="num">{suggested ? `${suggested.toString()} ${r.unit}` : "—"}</td>
      <td style={{ width: 110 }}>
        <input className="cell num" name="orderQty" inputMode="decimal" defaultValue={n(r.orderQty)} placeholder={suggested?.toString() ?? ""} aria-label={`${r.name} order`} />
      </td>
    </tr>
  );
}

export function OrderSheetForm({ action, rows }: { action: Action; rows: OrderRow[] }) {
  const vendors = [...new Set(rows.map((r) => r.vendor ?? ""))];
  return (
    <ActionForm action={action} submitLabel="Save order guide" className="stack">
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Par</th><th className="num">On hand</th><th className="num">Suggested</th><th className="num">Order</th></tr></thead>
          {vendors.map((v) => (
            <tbody key={v}>
              <tr><th colSpan={5} style={{ position: "static", background: "#eef2fb" }}>{v || "No vendor"}</th></tr>
              {rows.filter((r) => (r.vendor ?? "") === v).map((r) => <Row key={r.id} r={r} />)}
            </tbody>
          ))}
        </table>
      </div>
      <p className="small muted">Count what&apos;s on hand. Suggested = par minus on hand, rounded up. Leave Order blank to use the suggestion, or type a different amount.</p>
    </ActionForm>
  );
}

export function OrderItemForm({ action, initial, vendors }: { action: Action; initial?: OrderRow & { active: boolean }; vendors: string[] }) {
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add item"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Item<input name="name" defaultValue={initial?.name} required placeholder="Turkey breast" /></label>
        <label className="field">Vendor<input name="vendor" list="order-vendors" defaultValue={initial?.vendor ?? ""} placeholder="Sysco" /></label>
        <label className="field">Order unit<input name="unit" defaultValue={initial?.unit ?? "case"} required /></label>
        <label className="field">Par (keep this many on hand)<input name="par" inputMode="decimal" defaultValue={initial ? n(initial.par) : ""} required /></label>
        <label className="field">Storage area<input name="storageArea" defaultValue={initial?.storageArea ?? ""} placeholder="Walk-in, dry storage…" /></label>
      </div>
      <datalist id="order-vendors">{vendors.map((v) => <option key={v} value={v} />)}</datalist>
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (uncheck to take it off the guide)</label>}
    </ActionForm>
  );
}
