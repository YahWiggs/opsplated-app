import { getDb } from "@/db/client";
import { MAX_UPLOAD_BYTES } from "@/domain/files";
import { readUpload, withLocationApi } from "@/server/api";
import { importSalesFile } from "@/server/services/sales";
import { getStorage } from "@/server/storage";

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/sales">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "sales:import", async (ctx) => {
    const { file, form, bytes } = await readUpload(req, MAX_UPLOAD_BYTES);
    const report = await importSalesFile(getDb(), getStorage(), ctx, { bytes, name: file.name }, {
      refundsIncludedInNet: form.get("refundsIncludedInNet") !== "false",
    });
    return { report: { id: report.id } };
  });
}
