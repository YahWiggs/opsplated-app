import { LABOR_TEMPLATE_CSV } from "@/domain/labor/laborImport";

export function GET() {
  return new Response(LABOR_TEMPLATE_CSV, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="opsplated-labor-template.csv"' },
  });
}
