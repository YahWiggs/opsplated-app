"use client";
import { useState, useTransition } from "react";
import { applyFranchiseTemplateAction } from "./actions";

export function ApplyFranchiseSet({ locationId, setKey, name, hasRecipes }: { locationId: string; setKey: string; name: string; hasRecipes: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="stack">
      <div>
        <button
          className={hasRecipes ? "btn secondary small" : "btn small"}
          disabled={pending}
          onClick={() => start(async () => {
            const r = await applyFranchiseTemplateAction(locationId, setKey);
            setMsg(r ? { ok: r.ok, text: r.message ?? "Done." } : null);
          })}
        >
          {pending ? `Adding ${name} recipes… this can take a minute` : hasRecipes ? `Add ${name} recipes again / link new products` : `Add ${name} recipes`}
        </button>
      </div>
      {msg && <span className="small" style={{ color: msg.ok ? undefined : "var(--bad)" }}>{msg.text}</span>}
    </div>
  );
}
