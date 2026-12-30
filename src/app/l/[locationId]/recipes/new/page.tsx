import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { bookChoices } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { recipeChoices } from "../choices";
import { RecipeEditor } from "../RecipeEditor";

export const metadata: Metadata = { title: "New recipe" };

export default async function NewRecipe({ params, searchParams }: PageProps<"/l/[locationId]/recipes/new">) {
  const { locationId } = await params;
  const bookParam = String((await searchParams).book ?? "");
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  const [choices, [loc], books] = await Promise.all([recipeChoices(db, ctx), db.select().from(locations).where(eq(locations.id, ctx.locationId)), bookChoices(db, ctx)]);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/recipes`}>← Recipes</Link></p>
      <h1>New recipe</h1>
      {choices.length === 0 ? <p className="notice warn">Add ingredients first. <Link href={`/l/${locationId}/inventory/ingredients`}>Ingredients</Link></p> : (
        <RecipeEditor locationId={locationId} choices={choices} books={books} defaultBookId={books.some((b) => b.id === bookParam) ? bookParam : undefined} today={businessDate(new Date(), loc.timezone, loc.businessDayCutoff)} />
      )}
    </div>
  );
}
