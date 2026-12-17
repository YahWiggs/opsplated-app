"use client";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { createMenuItemAction, createModifierAction, setMenuItemRecipeAction } from "./actions";

export function MenuItemRecipeSelect({ locationId, menuItemId, recipeId, recipes }: { locationId: string; menuItemId: string; recipeId: string | null; recipes: { id: string; name: string }[] }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <select
        aria-label="Recipe"
        defaultValue={recipeId ?? ""}
        disabled={pending}
        onChange={(e) => start(async () => {
          const r = await setMenuItemRecipeAction(locationId, menuItemId, e.target.value || null);
          setErr(r && !r.ok ? r.message : null);
        })}
      >
        <option value="">No recipe</option>
        {recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
      {err && <span className="small" style={{ color: "var(--bad)" }}> {err}</span>}
    </>
  );
}

export function NewMenuItemForm({ locationId, recipes }: { locationId: string; recipes: { id: string; name: string }[] }) {
  const [res, action, pending] = useActionState(createMenuItemAction.bind(null, locationId), null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (res?.ok) ref.current?.reset();
  }, [res]);
  return (
    <form ref={ref} action={action} className="row" style={{ alignItems: "end" }}>
      <label className="field">Menu item<input name="name" required placeholder="As named in your POS" /></label>
      <label className="field">Recipe<select name="recipeId"><option value="">None yet</option>{recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <button className="btn small" disabled={pending}>Add</button>
      {res && !res.ok && <span className="small" style={{ color: "var(--bad)" }}>{res.message}</span>}
    </form>
  );
}

export function NewModifierForm({ locationId, ingredients }: { locationId: string; ingredients: { id: string; name: string; units: string[] }[] }) {
  const [name, setName] = useState("");
  const [rows, setRows] = useState([{ ingredientId: "", quantity: "", unit: "" }]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const by = new Map(ingredients.map((i) => [i.id, i]));
  return (
    <div className="card stack">
      <label className="field">Modifier<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add bacon, No bun…" /></label>
      {rows.map((r, i) => (
        <div className="row" key={i} style={{ alignItems: "end" }}>
          <label className="field">Ingredient
            <select value={r.ingredientId} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, ingredientId: e.target.value, unit: by.get(e.target.value)?.units[0] ?? "" } : x)))}>
              <option value="">Choose…</option>
              {ingredients.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label className="field" style={{ width: 110 }}>Change<input inputMode="decimal" placeholder="+30 or −1" value={r.quantity} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} /></label>
          <label className="field" style={{ width: 100 }}>Unit
            <select value={r.unit} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))}>
              {(by.get(r.ingredientId)?.units ?? [""]).map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn secondary small" onClick={() => setRows([...rows, { ingredientId: "", quantity: "", unit: "" }])}>Add ingredient</button>
        <button type="button" className="btn small" disabled={pending} onClick={() => start(async () => {
          const r = await createModifierAction(locationId, { name, lines: rows.map((x) => ({ ...x, quantity: x.quantity.replace("−", "-").replace("+", "") })) });
          if (!r) return;
          setMsg({ ok: r.ok, text: r.ok ? (r.message ?? "Added.") : r.message });
          if (r.ok) { setName(""); setRows([{ ingredientId: "", quantity: "", unit: "" }]); }
        })}>Save modifier</button>
      </div>
      {msg && <p className={`notice ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</p>}
    </div>
  );
}
