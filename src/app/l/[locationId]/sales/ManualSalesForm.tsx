"use client";
import { useActionState, useState } from "react";
import { manualSalesAction } from "./actions";

export function ManualSalesForm({ locationId }: { locationId: string }) {
  const [state, action, pending] = useActionState(manualSalesAction.bind(null, locationId), null);
  const [period, setPeriod] = useState<"daily" | "weekly">("daily");
  return (
    <form action={action} className="card stack">
      <h3>Enter sales by hand</h3>
      <div className="row">
        <label className="check"><input type="radio" name="period" value="daily" checked={period === "daily"} onChange={() => setPeriod("daily")} /> One day</label>
        <label className="check"><input type="radio" name="period" value="weekly" checked={period === "weekly"} onChange={() => setPeriod("weekly")} /> One week</label>
      </div>
      <div className="grid2">
        <label className="field">{period === "daily" ? "Business date" : "Week start"}<input type="date" name="startDate" required /></label>
        {period === "weekly" && <label className="field">Week end<input type="date" name="endDate" required /></label>}
        <label className="field">Net food sales<input name="netFood" inputMode="decimal" required /></label>
        <label className="field">Net beverage sales<input name="netBeverage" inputMode="decimal" /></label>
        <label className="field">Other net sales<input name="netOther" inputMode="decimal" /></label>
        <label className="field">Discounts<input name="discounts" inputMode="decimal" /></label>
        <label className="field">Sales tax<input name="tax" inputMode="decimal" /></label>
        <label className="field">Tips<input name="tips" inputMode="decimal" /></label>
        <label className="field">Gift cards sold<input name="giftCardSold" inputMode="decimal" /></label>
        <label className="field">Number of checks (orders)<input name="checkCount" inputMode="numeric" /></label>
      </div>
      <p className="small muted">Enter net sales after discounts and refunds. Tax, tips and gift card sales are recorded but never counted as sales. The number of checks is used for average check.</p>
      {state && !state.ok && <p className="notice bad" role="alert">{state.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{pending ? "Saving…" : "Save for review"}</button>
    </form>
  );
}
