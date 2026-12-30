import "server-only";
import { asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { recipes, recipeVersions } from "@/db/schema";
import { unitChoicesFor, unitChoicesForYield } from "@/lib/units";
import type { LocationContext } from "@/server/access";
import { listIngredients, unitsOf } from "@/server/services/inventory";
import type { Choice } from "./RecipeEditor";

export async function recipeChoices(db: DbOrTx, ctx: LocationContext): Promise<Choice[]> {
  const [ings, versions, rs] = await Promise.all([
    listIngredients(db, ctx),
    // Yield units only; the editor never needs recipe lines here.
    db.select({ recipeId: recipeVersions.recipeId, yieldUnit: recipeVersions.yieldUnit }).from(recipeVersions).where(eq(recipeVersions.organizationId, ctx.organizationId)).orderBy(asc(recipeVersions.version)),
    db.select({ id: recipes.id, name: recipes.name, kind: recipes.kind }).from(recipes).where(eq(recipes.organizationId, ctx.organizationId)),
  ]);
  const latestYield = new Map<string, string>();
  for (const v of versions) latestYield.set(v.recipeId, v.yieldUnit);
  return [
    ...ings.map((i) => ({ id: i.id, name: i.name, kind: "ingredient" as const, units: unitChoicesFor({ ...unitsOf(i), displayUnit: i.displayUnit }) })),
    ...rs.filter((r) => r.kind === "prep").map((r) => ({ id: r.id, name: r.name, kind: "recipe" as const, units: unitChoicesForYield(latestYield.get(r.id) ?? "portion") })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}
