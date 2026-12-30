import { getDb } from "@/db/client";
import { readUpload, withLocationApi } from "@/server/api";
import { AppError } from "@/server/errors";
import { importRecipesCsv } from "@/server/services/recipes";

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/recipes/import">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "inventory:manage", async (ctx) => {
    const { file, form, bytes } = await readUpload(req, 2 * 1024 * 1024);
    if (!/\.csv$/i.test(file.name)) throw new AppError("unsupported_file", "Upload the recipe CSV.");
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    // The new versions go into a recipe book named after the file ("Schlotzskys Q4 updated.csv").
    const name = String(form.get("bookName") ?? "").trim() || file.name.replace(/\.csv$/i, "").replace(/[_]+/g, " ").trim();
    const r = await importRecipesCsv(getDb(), ctx, text, { name, source: "import" });
    return { ...r, message: `Added ${r.created} recipe version${r.created === 1 ? "" : "s"}${r.created ? ` to the book "${name}"` : ""}${r.skipped ? `, skipped ${r.skipped} already saved` : ""}.` };
  });
}
