import { getDb } from "@/db/client";
import { readUpload, withLocationApi } from "@/server/api";
import { AppError } from "@/server/errors";
import { importRecipesCsv } from "@/server/services/recipes";

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/recipes/import">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "inventory:manage", async (ctx) => {
    const { file, bytes } = await readUpload(req, 2 * 1024 * 1024);
    if (!/\.csv$/i.test(file.name)) throw new AppError("unsupported_file", "Upload the recipe CSV.");
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const r = await importRecipesCsv(getDb(), ctx, text);
    return { ...r, message: `Added ${r.created} recipe version${r.created === 1 ? "" : "s"}${r.skipped ? `, skipped ${r.skipped} already saved` : ""}.` };
  });
}
