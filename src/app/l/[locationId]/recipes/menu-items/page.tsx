import type { Metadata } from "next";
import Link from "next/link";
import { unitChoicesFor } from "@/lib/units";
import { can } from "@/server/access";
import { listIngredients, unitsOf } from "@/server/services/inventory";
import { listMenuItems, listModifiers, menuRecipeNames } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { MenuItemsTable, NewMenuItemForm, NewModifierForm } from "../MenuAndModifiers";

export const metadata: Metadata = { title: "Menu items and modifiers" };

export default async function MenuItemsPage({ params }: PageProps<"/l/[locationId]/recipes/menu-items">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:manage", "reports:read"]);
  const manage = can(ctx, "inventory:manage");
  const [items, mods, ings, menuRecipes] = await Promise.all([listMenuItems(db, ctx), listModifiers(db, ctx), listIngredients(db, ctx), menuRecipeNames(db, ctx)]);
  const ingName = new Map(ings.map((i) => [i.id, i.name]));
  const base = `/l/${locationId}/recipes`;
  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Recipes</Link></p>
      <h1>Menu items and modifiers</h1>
      <h2>POS menu items</h2>
      <p className="small muted">Each item sold needs a recipe for theoretical food cost. Items not linked here show up as gaps in coverage.</p>
      {items.length === 0 ? <div className="card muted">No menu items yet.</div> : (
        <MenuItemsTable locationId={locationId} manage={manage} recipesHref={base} recipes={menuRecipes} items={items.map(({ item }) => ({ id: item.id, name: item.name, recipeId: item.recipeId }))} />
      )}
      {manage && <NewMenuItemForm locationId={locationId} recipes={menuRecipes} />}
      <h2>Modifiers</h2>
      {mods.length === 0 ? <div className="card muted">No modifiers yet.</div> : (
        <ul className="card">
          {mods.map((m) => <li key={m.id}><b>{m.name}</b>: {m.lines.map((l) => `${Number(l.quantity) > 0 ? "+" : ""}${Number(l.quantity)} ${l.unit} ${ingName.get(l.ingredientId) ?? ""}`).join(", ")}</li>)}
        </ul>
      )}
      {manage && <NewModifierForm locationId={locationId} ingredients={ings.map((i) => ({ id: i.id, name: i.name, units: unitChoicesFor({ ...unitsOf(i), displayUnit: i.displayUnit }) }))} />}
    </div>
  );
}
