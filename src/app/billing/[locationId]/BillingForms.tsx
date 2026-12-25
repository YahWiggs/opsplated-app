"use client";
import { startTransition, useActionState, useState } from "react";
import { PLANS, planPrice, TRIAL_DAYS } from "@/domain/billing";
import { openPortalAction, startCheckoutAction } from "./actions";

export function SubscribeForm({ locationId, locations, trial, founderOpen }: { locationId: string; locations: number; trial: boolean; founderOpen: boolean }) {
  const [error, action, pending] = useActionState(startCheckoutAction.bind(null, locationId), null);
  const [plan, setPlan] = useState<"monthly" | "annual">("monthly");
  const [code, setCode] = useState("");
  // Not <form action>: React resets those after an error, which would switch the plan back to monthly.
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  }
  const each = locations > 1 ? ` for ${locations} locations` : "";
  return (
    <form onSubmit={submit} className="stack">
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only">Choose a plan</legend>
        <label className="check plan-option">
          <input type="radio" name="plan" value="monthly" checked={plan === "monthly"} onChange={() => setPlan("monthly")} />
          <span><b>{planPrice(PLANS.monthly, locations)} a month</b>{each}</span>
        </label>
        <label className="check plan-option">
          <input type="radio" name="plan" value="annual" checked={plan === "annual"} onChange={() => setPlan("annual")} />
          <span><b>{planPrice(PLANS.annual, locations)} a year</b>{each} <span className="pill ok">2 months free</span></span>
        </label>
      </fieldset>
      {founderOpen && (
        <label className="field">
          Founder code (optional)
          <input name="founderCode" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
      )}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button className="btn" disabled={pending}>{pending ? "Opening checkout…" : trial ? `Start ${TRIAL_DAYS}-day free trial` : "Subscribe"}</button>
      <p className="muted small">
        Sales tax is added where it applies.{" "}
        {trial
          ? `Your card isn't charged today. After ${TRIAL_DAYS} days the plan renews automatically until you cancel. Cancel any time from this page.`
          : "Your card is charged today and the plan renews automatically until you cancel. Cancel any time from this page."}
      </p>
    </form>
  );
}

export function ManageButton({ locationId }: { locationId: string }) {
  const [error, action, pending] = useActionState(openPortalAction.bind(null, locationId), null);
  return (
    <form action={action} className="stack">
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button className="btn" disabled={pending}>{pending ? "Opening…" : "Manage billing"}</button>
      <p className="muted small">Change your card or plan, download receipts, or cancel.</p>
    </form>
  );
}
