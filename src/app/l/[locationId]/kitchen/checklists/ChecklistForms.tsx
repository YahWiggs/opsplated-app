"use client";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import type { KitchenResult } from "../actions";
import { ActionButton, ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;

export interface TaskView {
  id: string;
  title: string;
  done: { initials: string | null; time: string } | null;
}

/** Initials typed once are remembered on this device for ticking tasks. */
function useInitials() {
  const [initials, setInitials] = useState("");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the saved value after hydration
    setInitials(window.localStorage.getItem("opsplated-initials") ?? "");
  }, []);
  const save = (v: string) => {
    setInitials(v);
    window.localStorage.setItem("opsplated-initials", v);
  };
  return [initials, save] as const;
}

function Task({ t, toggle, initials, canEdit }: { t: TaskView; toggle: (done: boolean, initials: string) => Promise<KitchenResult>; initials: string; canEdit: boolean }) {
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
        style={{ width: 22, height: 22, minHeight: 0 }}
        onChange={(e) => {
          const done = e.target.checked;
          if (done && !initials.trim()) {
            setErr("Enter your initials above first.");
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
      {t.done && <span className="small muted">{t.done.initials ? `${t.done.initials} · ` : ""}{t.done.time}</span>}
      {err && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{err}</span>}
    </div>
  );
}

export function ChecklistCard({
  name,
  due,
  tasks,
  toggles,
  canEdit,
}: {
  name: string;
  due: string | null;
  tasks: TaskView[];
  toggles: Record<string, (done: boolean, initials: string) => Promise<KitchenResult>>;
  canEdit: boolean;
}) {
  const [initials, setInitials] = useInitials();
  const done = tasks.filter((t) => t.done).length;
  return (
    <div className="card stack" style={{ gap: 6 }}>
      <div className="spread">
        <h3 style={{ margin: 0 }}>{name}</h3>
        <span className={`pill ${done === tasks.length && tasks.length ? "ok" : ""}`}>{done}/{tasks.length} done{due ? ` · due ${due}` : ""}</span>
      </div>
      {canEdit && (
        <label className="field" style={{ maxWidth: 160 }}>Your initials<input value={initials} onChange={(e) => setInitials(e.target.value.slice(0, 8))} autoComplete="off" /></label>
      )}
      {tasks.length === 0 && <p className="small muted">No tasks yet.</p>}
      {tasks.map((t) => <Task key={t.id} t={t} toggle={toggles[t.id]} initials={initials} canEdit={canEdit} />)}
    </div>
  );
}

export function ChecklistForm({ action, initial }: { action: Action; initial?: { name: string; dueTime: string | null; active: boolean } }) {
  return (
    <ActionForm action={action} submitLabel={initial ? "Save" : "Add checklist"} resetOnSuccess={!initial} className={initial ? "stack" : "card stack"}>
      <div className="grid2">
        <label className="field">Checklist name<input name="name" defaultValue={initial?.name} required placeholder="Opening, Closing, Weekly cleaning…" /></label>
        <label className="field">Due by (optional)<input name="dueTime" type="time" defaultValue={initial?.dueTime ?? ""} /></label>
      </div>
      {!initial && (
        <label className="field">Tasks, one per line
          <textarea name="tasks" rows={6} placeholder={"Turn on ovens and hot wells\nSet up the line\nCheck the walk-in temp\nCount the drawer"} />
        </label>
      )}
      {initial && <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Active</label>}
    </ActionForm>
  );
}

export function AddTasksForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} submitLabel="Add tasks" resetOnSuccess className="stack">
      <label className="field">Add tasks, one per line<textarea name="tasks" rows={3} required /></label>
    </ActionForm>
  );
}

export function TaskSetupList({ tasks }: { tasks: { id: string; title: string; remove: () => Promise<KitchenResult> }[] }) {
  if (tasks.length === 0) return <p className="small muted">No tasks yet.</p>;
  return (
    <div>
      {tasks.map((t, i) => (
        <div key={t.id} className="task-row">
          <span className="muted num" style={{ minWidth: 22 }}>{i + 1}.</span>
          <span style={{ flex: 1 }}>{t.title}</span>
          <ActionButton run={t.remove} label="Remove" confirm="Remove task?" />
        </div>
      ))}
    </div>
  );
}
