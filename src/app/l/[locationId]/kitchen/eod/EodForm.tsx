"use client";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

export function EodForm({
  action,
  initial,
}: {
  action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
  initial: { cashOverShort: string | null; deposit: string | null; notes: string | null; initials: string | null; signed: boolean };
}) {
  const n = (v: string | null) => (v === null ? "" : String(Number(v)));
  return (
    <ActionForm action={action} submitLabel="Save" className="card stack no-print">
      <div className="grid2">
        <label className="field">Cash over / short ($)<input name="cashOverShort" inputMode="decimal" defaultValue={n(initial.cashOverShort)} placeholder="-2.50 if short" /></label>
        <label className="field">Deposit ($)<input name="deposit" inputMode="decimal" defaultValue={n(initial.deposit)} /></label>
        <label className="field">Manager initials<input name="initials" maxLength={8} defaultValue={initial.initials ?? ""} autoComplete="off" /></label>
      </div>
      <label className="field">Notes for the day<textarea name="notes" rows={4} defaultValue={initial.notes ?? ""} placeholder="How the day went, anything the owner should know" /></label>
      <label className="check"><input type="checkbox" name="intent" value="sign" defaultChecked={initial.signed} /> Sign off the day (needs initials)</label>
    </ActionForm>
  );
}
