"use client";
import { useState, useTransition } from "react";
import { applyFranchiseTemplateAction, shareAdditionsAction } from "./actions";

export function ApplyFranchiseSet({ locationId, setKey, name, hasRecipes, hasUpdates }: { locationId: string; setKey: string; name: string; hasRecipes: boolean; hasUpdates: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="stack">
      <div>
        <button
          className={hasRecipes && !hasUpdates ? "btn secondary small" : "btn small"}
          disabled={pending}
          onClick={() => start(async () => {
            const r = await applyFranchiseTemplateAction(locationId, setKey);
            setMsg(r ? { ok: r.ok, text: r.message ?? "Done." } : null);
          })}
        >
          {pending ? `Adding ${name} recipes… this can take a minute` : hasUpdates ? `Get the new ${name} items` : hasRecipes ? `Add ${name} recipes again / link new products` : `Add ${name} recipes`}
        </button>
      </div>
      {msg && <span className="small" style={{ color: msg.ok ? undefined : "var(--bad)" }}>{msg.text}</span>}
    </div>
  );
}

export function ShareAdditions({ locationId, setKey }: { locationId: string; setKey: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="stack">
      <div>
        <button className="btn secondary small" disabled={pending} onClick={() => start(async () => {
          const r = await shareAdditionsAction(locationId, setKey);
          setMsg(r ? { ok: r.ok, text: r.message ?? "Done." } : null);
        })}>
          {pending ? "Checking…" : "Share my new items now"}
        </button>
      </div>
      {msg && <span className="small" style={{ color: msg.ok ? undefined : "var(--bad)" }}>{msg.text}</span>}
    </div>
  );
}
