import { getDb } from "@/db/client";
import { readUpload, withLocationApi } from "@/server/api";
import { AppError } from "@/server/errors";
import { saveTemplateFile } from "@/server/services/franchiseTemplates";

/** Platform admins upload a franchise recipe set one file at a time (ingredient list, then recipes). */
export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/franchise-templates">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "location:read", async (ctx) => {
    const { file, form, bytes } = await readUpload(req, 4 * 1024 * 1024);
    if (!/\.csv$/i.test(file.name)) throw new AppError("unsupported_file", "Upload a CSV file.");
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return saveTemplateFile(getDb(), ctx.userId, { key: String(form.get("key") ?? ""), name: String(form.get("name") ?? "") }, text);
  });
}
