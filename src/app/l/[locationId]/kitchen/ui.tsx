"use client";
import { ReactNode, startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import type { KitchenResult } from "./actions";

/**
 * A form bound to a kitchen server action, with its result shown underneath.
 * React clears a form after its action runs; forms that should keep what was typed
 * (edit forms, adding several shifts in a row) submit through a transition instead.
 */
export function ActionForm({
  action,
  children,
  submitLabel,
  resetOnSuccess = false,
  className = "card stack",
}: {
  action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
  children: ReactNode;
  submitLabel: string;
  resetOnSuccess?: boolean;
  className?: string;
}) {
  const [res, formAction, pending] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (res?.ok && resetOnSuccess) ref.current?.reset();
  }, [res, resetOnSuccess]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      onSubmit={(e) => {
        if (resetOnSuccess) return;
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      {children}
      {res && <p className={`notice ${res.ok ? "ok" : "bad"}`} role="status">{res.message}</p>}
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{pending ? "Saving…" : submitLabel}</button>
    </form>
  );
}

/** A small button that calls an action, optionally after an inline "are you sure". */
export function ActionButton({
  run,
  label,
  confirm,
  tone = "secondary",
}: {
  run: () => Promise<KitchenResult>;
  label: string;
  confirm?: string;
  tone?: "secondary" | "danger" | "primary";
}) {
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [res, setRes] = useState<KitchenResult>(null);
  const cls = `btn small ${tone === "primary" ? "" : tone}`;
  const go = () =>
    start(async () => {
      setRes(await run());
      setAsking(false);
    });
  return (
    <span className="row" style={{ gap: 6 }}>
      {asking ? (
        <>
          <span className="small">{confirm}</span>
          <button type="button" className="btn small danger" disabled={pending} onClick={go}>{pending ? "…" : "Yes"}</button>
          <button type="button" className="btn small secondary" onClick={() => setAsking(false)}>No</button>
        </>
      ) : (
        <button type="button" className={cls} disabled={pending} onClick={() => (confirm ? setAsking(true) : go())}>{pending ? "…" : label}</button>
      )}
      {res && !res.ok && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{res.message}</span>}
      {res && res.ok && !confirm && <span className="small muted" role="status">{res.message}</span>}
    </span>
  );
}

/** Collapsible editor row: shows a summary until "Edit" is pressed. */
export function Editable({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="spread">
        {summary}
        <button type="button" className="btn small secondary" onClick={() => setOpen(!open)}>{open ? "Close" : "Edit"}</button>
      </div>
      {open && children}
    </div>
  );
}

/** Opens the browser's print dialog for the current page. */
export function PrintButton({ label = "Print" }: { label?: string }) {
  return <button type="button" className="btn small secondary no-print" onClick={() => window.print()}>{label}</button>;
}
