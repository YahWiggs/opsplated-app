import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { usd } from "@/lib/format";
import { unitChoicesFor } from "@/lib/units";
import { can } from "@/server/access";
import { listIngredients, unitsOf } from "@/server/services/inventory";
import { listMenuItems, listModifiers, listRecipes } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { Uploader } from "@/components/Uploader";
import { MenuItemRecipeSelect, NewMenuItemForm, NewModifierForm } from "./MenuAndModifiers";

export const metadata: Metadata = { title: "Recipes" };

export default async function Recipes({ params }: PageProps<"/l/[locationId]/recipes">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const [rs, items, mods, ings] = await Promise.all([listRecipes(db, ctx, today), listMenuItems(db, ctx), listModifiers(db, ctx), listIngredients(db, ctx)]);
  const manage = can(ctx.role, "inventory:manage");
  const menuRecipes = rs.filter((r) => r.kind === "menu").map((r) => ({ id: r.id, name: r.name }));
  const ingName = new Map(ings.map((i) => [i.id, i.name]));
  const base = `/l/${locationId}/recipes`;
  const table = (kind: "menu" | "prep") => {
    const list = rs.filter((r) => r.kind === kind);
    if (!list.length) return <div className="card muted">None yet.</div>;
    return (
      <div className="tablewrap">
        <table>
          <thead><tr><th>Recipe</th><th>Makes</th><th className="num">Cost</th><th className="num">Versions</th></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id}>
                <td><Link href={`${base}/${r.id}`}>{r.name}</Link>{r.errors.length > 0 && <span className="pill bad" style={{ marginLeft: 6 }}>Check</span>}</td>
                <td>{r.current ? `${Number(r.current.yieldQuantity)} ${r.current.yieldUnit}` : "—"}</td>
                <td className="num">{r.costPerYield ? <>{usd(r.costPerYield)}{r.current ? ` / ${r.current.yieldUnit}` : ""}{!r.costComplete && <span className="pill warn" style={{ marginLeft: 6 }}>Partial</span>}</> : "—"}</td>
                <td className="num">{r.versions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };
  return (
    <div className="stack">
      <div className="spread">
        <h1>Recipes</h1>
        <div className="row">
          {manage && <Link className="btn" href={`${base}/new`}>New recipe</Link>}
          {can(ctx.role, "reports:export") && <a className="btn secondary" href={`/api/locations/${locationId}/recipes/export`}>Export CSV</a>}
        </div>
      </div>
      <h2>Menu items</h2>
      {table("menu")}
      <h2>Prep recipes</h2>
      {table("prep")}
      <h2>POS menu items</h2>
      <p className="small muted">Each item sold needs a recipe for theoretical food cost. Items not linked here show up as gaps in coverage.</p>
      {items.length === 0 ? <div className="card muted">No menu items yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Menu item</th><th>Recipe</th></tr></thead>
            <tbody>
              {items.map(({ item, recipeName }) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{manage ? <MenuItemRecipeSelect locationId={locationId} menuItemId={item.id} recipeId={item.recipeId} recipes={menuRecipes} /> : recipeName ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {manage && <NewMenuItemForm locationId={locationId} recipes={menuRecipes} />}
      <h2>Modifiers</h2>
      {mods.length === 0 ? <div className="card muted">No modifiers yet.</div> : (
        <ul className="card">
          {mods.map((m) => <li key={m.id}><b>{m.name}</b>: {m.lines.map((l) => `${Number(l.quantity) > 0 ? "+" : ""}${Number(l.quantity)} ${l.unit} ${ingName.get(l.ingredientId) ?? ""}`).join(", ")}</li>)}
        </ul>
      )}
      {manage && <NewModifierForm locationId={locationId} ingredients={ings.map((i) => ({ id: i.id, name: i.name, units: unitChoicesFor({ ...unitsOf(i), displayUnit: i.displayUnit }) }))} />}
      {manage && (
        <>
          <h2>Import recipes</h2>
          <Uploader endpoint={`/api/locations/${locationId}/recipes/import`} accept=".csv" label="Upload a recipe CSV" />
          <p className="small muted">
            Columns: recipe, kind (menu or prep), effective_from, yield_quantity, yield_unit, item_type (ingredient or recipe), item, quantity, unit, usable_yield.
            Ingredients must already exist. Export first to see the format.
          </p>
        </>
      )}
    </div>
  );
}
