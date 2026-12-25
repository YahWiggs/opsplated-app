import { and, count, eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { countLines, inventoryMovements } from "@/db/schema";
import { getIngredient, listIngredients } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";
import { updateIngredientAction } from "../../actions";
import { IngredientForm } from "../IngredientForm";

export const metadata: Metadata = { title: "Edit ingredient" };

export default async function EditIngredient({ params }: PageProps<"/l/[locationId]/inventory/ingredients/[ingredientId]">) {
  const { locationId, ingredientId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  const ing = await getIngredient(db, ctx, ingredientId).catch(() => null);
  if (!ing) return <div className="card">Ingredient not found. <Link href={`/l/${locationId}/inventory/ingredients`}>Back</Link></div>;
  const [[m], [c], all] = await Promise.all([
    db.select({ n: count() }).from(inventoryMovements).where(eq(inventoryMovements.ingredientId, ing.id)),
    db.select({ n: count() }).from(countLines).where(and(eq(countLines.ingredientId, ing.id))),
    listIngredients(db, ctx, { includeInactive: true }),
  ]);
  const areas = [...new Set(all.flatMap((i) => (i.storageArea ? [i.storageArea] : [])))].sort();
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/inventory/ingredients`}>← Ingredients</Link></p>
      <h1>{ing.name}</h1>
      <IngredientForm
        action={updateIngredientAction.bind(null, locationId, ing.id)}
        initial={{ ...ing, customUnits: ing.customUnits ?? {} }}
        areas={areas}
        baseLocked={m.n + c.n > 0}
        submitLabel="Save"
      />
      {m.n + c.n > 0 && <p className="small muted">This item has stock history, so how it is measured cannot change. Make it inactive and add a new item instead.</p>}
    </div>
  );
}
