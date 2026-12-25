"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addVersionAction, createRecipeAction } from "./actions";

export interface Choice {
  id: string;
  name: string;
  kind: "ingredient" | "recipe";
  units: string[];
}

interface Line {
  key: string;
  ref: string; // "ingredient:<id>" | "recipe:<id>"
  quantity: string;
  unit: string;
  usable: string; // percent
}

let k = 0;
const blank = (): Line => ({ key: String(++k), ref: "", quantity: "", unit: "", usable: "100" });

export interface BookOption {
  id: string;
  name: string;
}

const NEW_BOOK = "__new";

export function RecipeEditor({ locationId, choices, books, defaultBookId, recipe, initial, today }: {
  locationId: string;
  choices: Choice[];
  /** Recipe books, newest first. The change is saved into the one picked. */
  books: BookOption[];
  defaultBookId?: string;
  /** Present when adding a version to an existing recipe. */
  recipe?: { id: string; name: string; kind: "menu" | "prep" };
  initial?: { yieldQuantity: string; yieldUnit: string; lines: { ref: string; quantity: string; unit: string; trimYield: string }[] };
  today: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"menu" | "prep">(recipe?.kind ?? "menu");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [bookId, setBookId] = useState(defaultBookId ?? books[0]?.id ?? NEW_BOOK);
  const [newBook, setNewBook] = useState("");
  const [yieldQuantity, setYieldQuantity] = useState(initial ? String(Number(initial.yieldQuantity)) : "1");
  const [yieldUnit, setYieldUnit] = useState(initial?.yieldUnit ?? "portion");
  const [lines, setLines] = useState<Line[]>(
    initial?.lines.length
      ? initial.lines.map((l) => ({ key: String(++k), ref: l.ref, quantity: String(Number(l.quantity)), unit: l.unit, usable: String(Number(l.trimYield) * 100) }))
      : [blank(), blank(), blank()],
  );
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const byRef = new Map(choices.map((c) => [`${c.kind}:${c.id}`, c]));
  const available = choices.filter((c) => !(recipe && c.kind === "recipe" && c.id === recipe.id));

  function set(i: number, patch: Partial<Line>) {
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function submit() {
    setError(null);
    setOk(null);
    if (bookId === NEW_BOOK && !newBook.trim()) return setError("Name the new recipe book, such as \"Q1 menu changes\".");
    const payload = {
      book: bookId === NEW_BOOK ? { newName: newBook } : { id: bookId },
      effectiveFrom,
      yieldQuantity,
      yieldUnit,
      lines: lines
        .filter((l) => l.ref && l.quantity.trim())
        .map((l) => {
          const [type, id] = l.ref.split(":");
          return {
            ingredientId: type === "ingredient" ? id : null,
            subRecipeId: type === "recipe" ? id : null,
            quantity: l.quantity,
            unit: l.unit,
            trimYield: l.usable.trim() ? `${l.usable}%` : null,
          };
        }),
    };
    start(async () => {
      const r = recipe ? await addVersionAction(locationId, recipe.id, payload) : await createRecipeAction(locationId, { name, kind, ...payload });
      if (!r) return;
      if (!r.ok) return setError(r.message);
      if (recipe) setOk(r.message ?? "Saved.");
      else router.push(`/l/${locationId}/recipes/${r.id}`);
    });
  }

  return (
    <div className="card stack">
      <div className="grid2">
        {!recipe && (
          <>
            <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ham Sandwich" /></label>
            <label className="field">
              Type
              <select value={kind} onChange={(e) => setKind(e.target.value as "menu" | "prep")}>
                <option value="menu">Menu item (sold)</option>
                <option value="prep">Prep recipe (used in other recipes)</option>
              </select>
            </label>
          </>
        )}
        <label className="field">Starts on<input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></label>
        <label className="field">
          Recipe book
          <select value={bookId} onChange={(e) => setBookId(e.target.value)}>
            {books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            <option value={NEW_BOOK}>New book…</option>
          </select>
        </label>
        {bookId === NEW_BOOK && <label className="field">New book name<input value={newBook} onChange={(e) => setNewBook(e.target.value)} placeholder="Q1 menu changes" maxLength={120} /></label>}
        <div className="row" style={{ alignItems: "end" }}>
          <label className="field" style={{ width: 100 }}>Makes<input inputMode="decimal" value={yieldQuantity} onChange={(e) => setYieldQuantity(e.target.value)} /></label>
          <label className="field" style={{ width: 120 }}>
            Unit
            <select value={yieldUnit} onChange={(e) => setYieldUnit(e.target.value)}>
              {["portion", "each", "lb", "oz", "kg", "g", "qt", "gal", "l", "ml", "cup"].map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Ingredient or prep recipe</th><th>Qty</th><th>Unit</th><th>Usable %</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const c = byRef.get(l.ref);
              return (
                <tr key={l.key}>
                  <td>
                    <select aria-label="Ingredient" value={l.ref} onChange={(e) => set(i, { ref: e.target.value, unit: byRef.get(e.target.value)?.units[0] ?? "" })} style={{ minWidth: 180 }}>
                      <option value="">Choose…</option>
                      <optgroup label="Ingredients">{available.filter((x) => x.kind === "ingredient").map((x) => <option key={x.id} value={`ingredient:${x.id}`}>{x.name}</option>)}</optgroup>
                      <optgroup label="Prep recipes">{available.filter((x) => x.kind === "recipe").map((x) => <option key={x.id} value={`recipe:${x.id}`}>{x.name}</option>)}</optgroup>
                    </select>
                  </td>
                  <td><input aria-label="Quantity" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} style={{ width: 80 }} /></td>
                  <td>
                    <select aria-label="Unit" value={l.unit} onChange={(e) => set(i, { unit: e.target.value })}>
                      {(c?.units ?? [""]).map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </td>
                  <td><input aria-label="Usable percent" inputMode="decimal" value={l.usable} onChange={(e) => set(i, { usable: e.target.value })} style={{ width: 64 }} /></td>
                  <td><button type="button" className="btn secondary small" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">✕</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button type="button" className="btn secondary small" style={{ justifySelf: "start" }} onClick={() => setLines([...lines, blank()])}>Add line</button>
      <p className="small muted">Usable % is what is left after trimming (e.g. 80 for onions). Quantities are for the whole batch; cost is shown per {yieldUnit}.</p>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {ok && <p className="notice ok" role="status">{ok}</p>}
      <button className="btn" disabled={pending} onClick={submit} style={{ justifySelf: "start" }}>{recipe ? "Save as new version" : "Save recipe"}</button>
    </div>
  );
}
