"use client";
import { useActionState } from "react";
import { createOrganizationAction } from "./actions";

const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function OnboardingForm({ franchiseSets = [] }: { franchiseSets?: { key: string; name: string }[] }) {
  const [error, action, pending] = useActionState(createOrganizationAction, null);
  const guess = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "America/New_York";
  return (
    <form action={action} className="stack">
      <label className="field">
        Business name
        <input name="organizationName" required minLength={2} placeholder="e.g. Main Street Hospitality LLC" />
      </label>
      <label className="field">
        Location name
        <input name="locationName" required minLength={2} placeholder="e.g. Downtown" />
      </label>
      <div className="grid2">
        <label className="field">
          Time zone
          <select name="timezone" defaultValue={ZONES.includes(guess) ? guess : "America/New_York"}>
            {ZONES.map((z) => <option key={z}>{z}</option>)}
          </select>
        </label>
        <label className="field">
          Week starts on
          <select name="weekStart" defaultValue="1">
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
        <label className="field">
          Business day ends at
          <input name="businessDayCutoff" type="time" defaultValue="04:00" max="11:59" required />
          <span className="small muted">Not your closing time. Work done after midnight but before this time counts toward the day before. 4:00 AM suits most stores.</span>
        </label>
        <label className="field">
          Food cost target %
          <input name="foodTargetPercent" inputMode="decimal" placeholder="e.g. 28" />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" name="includeBeverageInCogs" /> Count beverage purchases and sales with food
      </label>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {franchiseSets.length > 0 && (
        <label className="field">
          Franchise
          <select name="franchiseSet" defaultValue="">
            <option value="">Independent / none</option>
            {franchiseSets.map((t) => <option key={t.key} value={t.key}>{t.name}: start with the brand&apos;s ingredients and recipes</option>)}
          </select>
        </label>
      )}
      <button className="btn" disabled={pending}>{pending ? "Creating… adding recipes can take a minute" : "Create location"}</button>
    </form>
  );
}
