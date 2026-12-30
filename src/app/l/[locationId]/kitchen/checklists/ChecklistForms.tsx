"use client";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { POSITIONS, SHIFTS } from "@/domain/checklistTemplates";
import type { KitchenResult } from "../actions";
import { ActionButton, ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
type Toggle = (done: boolean, initials: string) => Promise<KitchenResult>;

export interface TaskView {
  id: string;
  section: string | null;
  title: string;
  done: { initials: string | null; time: string } | null;
}

const KEY = "opsplated-initials";

/** The name or initials typed once are remembered on this device, shared by every list on the page. */
function useInitials() {
  const [initials, setInitials] = useState("");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the saved value after hydration
    setInitials(window.localStorage.getItem(KEY) ?? "");
    const on = () => setInitials(window.localStorage.getItem(KEY) ?? "");
    window.addEventListener("opsplated-initials", on);
    return () => window.removeEventListener("opsplated-initials", on);
  }, []);
  const save = (v: string) => {
    setInitials(v);
    window.localStorage.setItem(KEY, v);
    window.dispatchEvent(new Event("opsplated-initials"));
  };
  return [initials, save] as const;
}

/** "Your name or initials" box at the top of the page. */
export function WhoAmI() {
  const [initials, setInitials] = useInitials();
  return (
    <label className="field" style={{ maxWidth: 280 }}>
      Your name or initials
      <input value={initials} onChange={(e) => setInitials(e.target.value.slice(0, 30))} autoComplete="off" placeholder="Needed to check off tasks" />
    </label>
  );
}

function Task({ t, toggle, initials, canEdit }: { t: TaskView; toggle: Toggle; initials: string; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [checked, setChecked] = useOptimistic(!!t.done);
  return (
    <div className={`task-row ${checked ? "done" : ""}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={pending || !canEdit}
        aria-label={t.title}
        style={{ width: 24, height: 24, minHeight: 0, flex: "none" }}
        onChange={(e) => {
          const done = e.target.checked;
          if (done && !initials.trim()) {
            setErr("Enter your name or initials at the top first.");
            return;
          }
          setErr(null);
          start(async () => {
            setChecked(done);
            const r = await toggle(done, initials);
            if (r && !r.ok) setErr(r.message);
          });
        }}
      />
      <span className="task-title" style={{ flex: 1 }}>{t.title}</span>
      {t.done && <span className="small muted" style={{ whiteSpace: "nowrap" }}>✓ {t.done.initials ? `${t.done.initials} · ` : ""}{t.done.time}</span>}
      {err && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{err}</span>}
    </div>
  );
}

export function ChecklistCard({
  name,
  meta,
  tasks,
  toggles,
  canEdit,
}: {
  name: string;
  meta: string;
  tasks: TaskView[];
  toggles: Record<string, Toggle>;
  canEdit: boolean;
}) {
  const [initials] = useInitials();
  const done = tasks.filter((t) => t.done).length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  return (
    <div className="card stack" style={{ gap: 4 }}>
      <div className="spread">
        <h3 style={{ margin: 0 }}>{name}</h3>
        <span className={`pill ${done === tasks.length && tasks.length ? "ok" : done ? "warn" : ""}`}>{done}/{tasks.length} done</span>
      </div>
      {meta && <div className="small muted">{meta}</div>}
      <div className="progress" aria-hidden><span style={{ width: `${pct}%` }} /></div>
      {tasks.length === 0 && <p className="small muted">No tasks yet.</p>}
      {tasks.map((t, i) => (
        <div key={t.id}>
          {t.section && t.section !== tasks[i - 1]?.section && <div className="task-section">{t.section}</div>}
          <Task t={t} toggle={toggles[t.id]} initials={initials} canEdit={canEdit} />
        </div>
      ))}
    </div>
  );
}

export function ChecklistForm({ action, initial }: { action: Action; initial?: { name: string; shift: string | null; position: string | null; dueTime: string | null; active: boolean } }) {
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add checklist"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Checklist name<input name="name" defaultValue={initial?.name} required placeholder="Close: Line" /></label>
        <label className="field">Shift
          <select name="shift" defaultValue={initial?.shift ?? ""}>
            <option value="">Any shift</option>
            {SHIFTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
        <label className="field">Position
          <select name="position" defaultValue={initial?.position ?? ""}>
            <option value="">Everyone</option>
            {POSITIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
        <label className="field">Due by (optional)<input name="dueTime" type="time" defaultValue={initial?.dueTime ?? ""} /></label>
      </div>
      {!initial && (
        <label className="field">Tasks, one per line (put a group before a colon)
          <textarea name="tasks" rows={6} placeholder={"Cleaning: Wipe and sanitize the make table\nCleaning: Sweep and mop under the line\nStocking: Restock wrap and bags"} />
        </label>
      )}
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active (uncheck to hide it)</label>}
    </ActionForm>
  );
}

export function AddTasksForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} submitLabel="Add tasks" resetOnSuccess className="stack">
      <label className="field">Add tasks, one per line (&quot;Group: Task&quot;)<textarea name="tasks" rows={3} required /></label>
    </ActionForm>
  );
}

export function TaskSetupList({ tasks }: { tasks: { id: string; section: string | null; title: string; remove: () => Promise<KitchenResult> }[] }) {
  if (tasks.length === 0) return <p className="small muted">No tasks yet.</p>;
  return (
    <div>
      {tasks.map((t, i) => (
        <div key={t.id} className="task-row">
          <span className="muted num" style={{ minWidth: 22 }}>{i + 1}.</span>
          <span style={{ flex: 1 }}>{t.section && <span className="muted">{t.section}: </span>}{t.title}</span>
          <ActionButton run={t.remove} label="Remove" confirm="Remove task?" />
        </div>
      ))}
    </div>
  );
}
