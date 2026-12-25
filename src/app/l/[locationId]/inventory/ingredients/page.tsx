import type { Metadata } from "next";
import Link from "next/link";
import { listIngredients } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";
import { BOTTLED_DRINKS } from "@/domain/inventory/bottledDrinks";
import { addBottledDrinksAction, createIngredientAction } from "../actions";
import { BottledDrinksButton } from "./BottledDrinksButton";
import { IngredientForm } from "./IngredientForm";

export const metadata: Metadata = { title: "Ingredients" };

export default async function Ingredients({ params }: PageProps<"/l/[locationId]/inventory/ingredients">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  const ings = await listIngredients(db, ctx, { includeInactive: true });
  const areas = [...new Set(ings.flatMap((i) => (i.storageArea ? [i.storageArea] : [])))].sort();
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/inventory`}>← Inventory</Link></p>
      <div className="spread">
        <h1>Ingredients</h1>
        <Link className="btn secondary" href={`/l/${locationId}/inventory/products`}>Link invoice products</Link>
      </div>
      <p className="small muted">Your ingredient list is shared by every location in your company. Each item is stored in one base unit so counts, invoices and recipes add up exactly.</p>
      <BottledDrinksButton action={addBottledDrinksAction.bind(null, locationId)} names={BOTTLED_DRINKS.map((d) => d.name)} />
      <h2>Add an ingredient</h2>
      <IngredientForm action={createIngredientAction.bind(null, locationId)} areas={areas} submitLabel="Add ingredient" />
      <h2>All ingredients ({ings.length})</h2>
      {ings.length === 0 ? <div className="card muted">None yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Name</th><th>Category</th><th>Measured in</th><th>Storage</th><th>Status</th></tr></thead>
            <tbody>
              {ings.map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/l/${locationId}/inventory/ingredients/${i.id}`}>{i.name}</Link></td>
                  <td style={{ textTransform: "capitalize" }}>{i.category}</td>
                  <td>{i.displayUnit ?? i.baseUnit}</td>
                  <td>{i.storageArea ?? "—"}</td>
                  <td>{i.active ? <span className="pill ok">Active</span> : <span className="pill">Inactive</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
