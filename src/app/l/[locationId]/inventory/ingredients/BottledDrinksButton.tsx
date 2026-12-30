"use client";
import { useActionState } from "react";
import type { ActionResult } from "../actions";
import type { BottledDrinksResult } from "@/server/services/bottledDrinks";

export function BottledDrinksButton({ action, names }: { action: (p: ActionResult) => Promise<ActionResult>; names: string[] }) {
  const [res, formAction, pending] = useActionState(action, null);
  const data = res?.ok ? (res.data as BottledDrinksResult | undefined) : undefined;
  return (
    <form action={formAction} className="card stack">
      <div className="spread">
        <div>
          <strong>Bottled drinks</strong>
          <p className="small muted">{names.join(", ")}. Each is counted by the bottle, and POS buttons that sell one use one from inventory.</p>
        </div>
        <button className="btn secondary" disabled={pending}>{pending ? "Adding…" : "Add bottled drinks"}</button>
      </div>
      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      {data && data.posNamesLinked.length > 0 && (
        <ul className="small">{data.posNamesLinked.map((l) => <li key={l.posName}>{l.posName} → {l.drink}</li>)}</ul>
      )}
      {data && data.posNamesSkipped.length > 0 && (
        <ul className="small muted">{data.posNamesSkipped.map((l) => <li key={l.posName}>Left alone: {l.posName} ({l.reason})</li>)}</ul>
      )}
    </form>
  );
}
