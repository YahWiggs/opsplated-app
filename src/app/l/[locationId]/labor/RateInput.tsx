"use client";
import { useState, useTransition } from "react";
import { setStaffRateAction } from "./actions";

/** An hourly pay rate box that saves when it loses focus or Enter is pressed. */
export function RateInput({ locationId, who, rate, label }: { locationId: string; who: { staffId: string } | { name: string }; rate: string | null; label: string }) {
  const initial = rate === null ? "" : Number(rate).toFixed(2);
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = () => {
    if (value.trim() === saved.trim()) return;
    start(async () => {
      const r = await setStaffRateAction(locationId, who, value);
      if (r?.ok) {
        setSaved(value);
        setMsg({ ok: true, text: "Saved" });
      } else setMsg({ ok: false, text: r?.message ?? "Could not save." });
    });
  };
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
      <span className="muted">$</span>
      <input
        aria-label={label}
        inputMode="decimal"
        placeholder="0.00"
        value={value}
        disabled={pending}
        onChange={(e) => { setValue(e.target.value); setMsg(null); }}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
        style={{ width: 72, textAlign: "right" }}
      />
      <span className="small muted">/h</span>
      {msg && <span className={`small ${msg.ok ? "muted" : ""}`} style={msg.ok ? undefined : { color: "var(--bad, #b42318)" }} role="status">{msg.text}</span>}
    </span>
  );
}
