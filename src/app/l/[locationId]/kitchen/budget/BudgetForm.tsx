"use client";
import { useState } from "react";
import type { KitchenResult } from "../actions";
import { BUDGET_CATEGORY_LABEL, BUDGET_PRIORITY_LABEL, BUDGET_STATUS_LABEL } from "../labels";
import { ActionForm } from "../ui";

export interface BudgetValues {
  title: string;
  category: string;
  priority: string;
  status: string;
  estimatedCost: string | null;
  actualCost: string | null;
  targetDate: string | null;
  purchasedOn: string | null;
  vendor: string | null;
  notes: string | null;
}

const n = (v: string | null) => (v === null ? "" : String(Number(v)));

export function BudgetForm({ action, initial }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; initial?: BudgetValues }) {
  const [status, setStatus] = useState(initial?.status ?? "planned");
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add to budget"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">What is it<input name="title" defaultValue={initial?.title} placeholder="Replace reach-in cooler gasket" required /></label>
        <label className="field">Type
          <select name="category" defaultValue={initial?.category ?? "replacement"}>{Object.entries(BUDGET_CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">Priority
          <select name="priority" defaultValue={initial?.priority ?? "soon"}>{Object.entries(BUDGET_PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">Status
          <select name="status" value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(BUDGET_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">Estimated cost ($)<input name="estimatedCost" inputMode="decimal" defaultValue={n(initial?.estimatedCost ?? null)} /></label>
        <label className="field">Needed by<input type="date" name="targetDate" defaultValue={initial?.targetDate ?? ""} /></label>
        {status === "purchased" && (
          <>
            <label className="field">Actual cost ($)<input name="actualCost" inputMode="decimal" defaultValue={n(initial?.actualCost ?? null)} /></label>
            <label className="field">Bought on<input type="date" name="purchasedOn" defaultValue={initial?.purchasedOn ?? ""} /></label>
          </>
        )}
        <label className="field">Vendor / contractor<input name="vendor" defaultValue={initial?.vendor ?? ""} placeholder="Optional" /></label>
      </div>
      <label className="field">Notes<textarea name="notes" rows={2} defaultValue={initial?.notes ?? ""} placeholder="Quotes, model numbers, why it's needed…" /></label>
    </ActionForm>
  );
}
