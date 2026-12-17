import "server-only";
import type { DbOrTx } from "@/db/client";
import { unitChoicesFor, unitChoicesForYield } from "@/lib/units";
import type { LocationContext } from "@/server/access";
import { listIngredients, unitsOf } from "@/server/services/inventory";
import { loadRecipeBook } from "@/server/services/recipes";
import { recipes } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { Choice } from "./RecipeEditor";

export async function recipeChoices(db: DbOrTx, ctx: LocationContext): Promise<Choice[]> {
  const [ings, book, rs] = await Promise.all([listIngredients(db, ctx), loadRecipeBook(db, ctx), db.select().from(recipes).where(eq(recipes.organizationId, ctx.organizationId))]);
  const latestYield = new Map<string, string>();
  for (const v of [...book.versions].sort((a, b) => a.version - b.version)) latestYield.set(v.recipeId, v.yieldUnit);
  return [
    ...ings.map((i) => ({ id: i.id, name: i.name, kind: "ingredient" as const, units: unitChoicesFor({ ...unitsOf(i), displayUnit: i.displayUnit }) })),
    ...rs.filter((r) => r.kind === "prep").map((r) => ({ id: r.id, name: r.name, kind: "recipe" as const, units: unitChoicesForYield(latestYield.get(r.id) ?? "portion") })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}
