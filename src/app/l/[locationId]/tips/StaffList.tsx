"use client";
import { useActionState, useTransition } from "react";
import { addStaffAction, setStaffActiveAction } from "../labor/actions";

interface Staff { id: string; name: string; jobTitle: string | null; active: boolean }

export function StaffList({ locationId, staff, canManage }: { locationId: string; staff: Staff[]; canManage: boolean }) {
  const [state, action, adding] = useActionState(addStaffAction.bind(null, locationId), null);
  const [pending, start] = useTransition();
  const active = staff.filter((s) => s.active);
  const inactive = staff.filter((s) => !s.active);
  return (
    <div className="card stack">
      <h3>Staff ({active.length})</h3>
      <p className="small muted">People are added automatically from approved labor files. Add anyone else here, such as catering help.</p>
      {active.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {active.map((s) => (
            <li key={s.id}>
              {s.name}{s.jobTitle && <span className="muted"> · {s.jobTitle}</span>}
              {canManage && (
                <button type="button" className="small" style={{ marginLeft: 8, background: "none", border: 0, color: "var(--muted)", textDecoration: "underline", cursor: "pointer" }} disabled={pending} onClick={() => start(async () => { await setStaffActiveAction(locationId, s.id, false); })}>
                  Hide
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form action={action} className="row" style={{ alignItems: "end" }}>
          <label className="field">Name<input name="name" required minLength={2} maxLength={120} /></label>
          <label className="field">Job (optional)<input name="jobTitle" maxLength={60} /></label>
          <button className="btn secondary" disabled={adding}>Add</button>
        </form>
      )}
      {state && <p className={`notice ${state.ok ? "ok" : "bad"}`} role="status">{state.ok ? state.message ?? "Saved." : state.message}</p>}
      {canManage && inactive.length > 0 && (
        <details>
          <summary className="small">Hidden ({inactive.length})</summary>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {inactive.map((s) => (
              <li key={s.id} className="muted">
                {s.name}{" "}
                <button type="button" className="small" style={{ background: "none", border: 0, color: "var(--teal)", textDecoration: "underline", cursor: "pointer" }} disabled={pending} onClick={() => start(async () => { await setStaffActiveAction(locationId, s.id, true); })}>
                  Show again
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
