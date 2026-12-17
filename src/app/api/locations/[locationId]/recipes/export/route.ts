import { getDb } from "@/db/client";
import { audit } from "@/server/access";
import { withLocationApi } from "@/server/api";
import { exportRecipesCsv } from "@/server/services/recipes";

export async function GET(_req: Request, { params }: RouteContext<"/api/locations/[locationId]/recipes/export">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "reports:export", async (ctx) => {
    const db = getDb();
    const csv = await exportRecipesCsv(db, ctx);
    await audit(db, ctx, "recipe.exported", "recipe", ctx.organizationId);
    return new Response(csv, {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="opsplated-recipes.csv"' },
    });
  });
}
