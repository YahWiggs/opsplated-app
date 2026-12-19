import { getDb } from "@/db/client";
import { MAX_UPLOAD_BYTES } from "@/domain/files";
import { readUpload, withLocationApi } from "@/server/api";
import { importLaborFile } from "@/server/services/labor";
import { getStorage } from "@/server/storage";

export async function POST(req: Request, { params }: RouteContext<"/api/locations/[locationId]/labor">) {
  const { locationId } = await params;
  return withLocationApi(locationId, "labor:manage", async (ctx) => {
    const { file, form, bytes } = await readUpload(req, MAX_UPLOAD_BYTES);
    const str = (k: string) => (String(form.get(k) ?? "").trim() || null);
    const report = await importLaborFile(getDb(), getStorage(), ctx, { bytes, name: file.name }, { startDate: str("periodStart"), endDate: str("periodEnd") });
    return { report: { id: report.id } };
  });
}
