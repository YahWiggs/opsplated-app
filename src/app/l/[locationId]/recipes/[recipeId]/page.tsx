import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { shortDate, usd } from "@/lib/format";
import { showQty, showUnitCost } from "@/lib/units";
import { can } from "@/server/access";
import { listIngredients, unitsOf } from "@/server/services/inventory";
import { bookChoices, getRecipeDetail } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { recipeChoices } from "../choices";
import { RecipeEditor } from "../RecipeEditor";

export const metadata: Metadata = { title: "Recipe" };

export default async function RecipePage({ params }: PageProps<"/l/[locationId]/recipes/[recipeId]">) {
  const { locationId, recipeId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:manage", "reports:read"]);
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const d = await getRecipeDetail(db, ctx, recipeId, today).catch(() => null);
  if (!d) return <div className="card">Recipe not found. <Link href={`/l/${locationId}/recipes`}>Back</Link></div>;
  const [ings, books] = await Promise.all([listIngredients(db, ctx, { includeInactive: true }), bookChoices(db, ctx)]);
  const bookName = new Map(books.map((b) => [b.id, b.name]));
  const ingBy = new Map(ings.map((i) => [i.id, i]));
  const manage = can(ctx, "inventory:manage");
  const current = d.versions.find((v) => v.version === d.currentVersion) ?? d.versions[0];
  const yieldUnit = current?.yieldUnit ?? "portion";
  const names = new Map<string, string>([...ings.map((i) => [i.id, i.name] as [string, string])]);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/recipes`}>← Recipes</Link></p>
      <div className="spread">
        <h1>{d.recipe.name}</h1>
        <span className="pill">{d.recipe.kind === "menu" ? "Menu item" : "Prep recipe"}</span>
      </div>
      <div className="cards">
        <div className="card stat">
          <div className="label">Cost per {yieldUnit}</div>
          <div className="value">{usd(d.cost.value, 2)}</div>
          {!d.cost.complete && <div className="note"><span className="pill warn">Partial: some costs missing</span></div>}
        </div>
        <div className="card stat"><div className="label">Version in use</div><div className="value">{d.currentVersion ? `v${d.currentVersion}` : "Not started yet"}</div></div>
      </div>
      {d.errors.length > 0 && <p className="notice bad">{d.errors.join(" ")}</p>}
      <h2>Raw ingredients per {yieldUnit}</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Ingredient</th><th className="num">Amount</th><th className="num">Unit cost</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {d.exploded.map((e) => {
              const ing = ingBy.get(e.ingredientId);
              const units = ing ? { ...unitsOf(ing), displayUnit: ing.displayUnit } : null;
              const cost = e.unitCost ? (Number(e.quantity) * Number(e.unitCost)).toFixed(4) : null;
              return (
                <tr key={e.ingredientId}>
                  <td>{ing?.name ?? "?"}</td>
                  <td className="num">{units ? showQty(e.quantity, units, 3) : e.quantity}</td>
                  <td className="num">{units ? showUnitCost(e.unitCost, units) : "—"}</td>
                  <td className="num">{cost ? usd(cost, 2) : <span className="pill warn">No cost</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted">Prep recipes are broken down into raw ingredients so nothing is counted twice. Costs use average cost from deliveries, or the latest invoice price.</p>
      <h2>Versions</h2>
      {d.versions.map((v) => (
        <details key={v.id} className="card" open={v.version === d.currentVersion}>
          <summary><b>v{v.version}</b> from {shortDate(v.effectiveFrom)} · makes {Number(v.yieldQuantity)} {v.yieldUnit}{v.version === d.currentVersion ? " · in use" : ""}
            {v.bookId && <> · <Link href={`/l/${locationId}/recipes/books/${v.bookId}`}>{bookName.get(v.bookId) ?? "recipe book"}</Link></>}
          </summary>
          <ul>
            {v.lines.map((l) => (
              <li key={l.id}>
                {Number(l.quantity)} {l.unit} {l.ingredientId ? names.get(l.ingredientId) : <Link href={`/l/${locationId}/recipes/${l.subRecipeId}`}>prep recipe</Link>}
                {Number(l.trimYield) < 1 ? ` (${(Number(l.trimYield) * 100).toFixed(0)}% usable)` : ""}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {manage && (
        <>
          <h2>Change this recipe</h2>
          <p className="small muted">Saved versions never change, so past food cost stays the same. Pick the date the change starts.</p>
          <RecipeEditor
            locationId={locationId}
            choices={await recipeChoices(db, ctx)}
            books={books}
            recipe={{ id: d.recipe.id, name: d.recipe.name, kind: d.recipe.kind }}
            today={today}
            initial={current ? { yieldQuantity: current.yieldQuantity, yieldUnit: current.yieldUnit, lines: current.lines.map((l) => ({ ref: l.ingredientId ? `ingredient:${l.ingredientId}` : `recipe:${l.subRecipeId}`, quantity: l.quantity, unit: l.unit, trimYield: l.trimYield })) } : undefined}
          />
        </>
      )}
    </div>
  );
}
