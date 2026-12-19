import { getDb } from "@/db/client";
import { MAX_UPLOAD_BYTES } from "@/domain/files";
import { readUpload, withLocationApi } from "@/server/api";
import { importItemSalesFile } from "@/server/services/itemSales";
import { getStorage } from "@/server/storage";

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/item-sales">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "sales:import", async (ctx) => {
    const { file, bytes } = await readUpload(req, MAX_UPLOAD_BYTES);
    const imp = await importItemSalesFile(getDb(), getStorage(), ctx, { bytes, name: file.name });
    return { import: { id: imp.id } };
  });
}
