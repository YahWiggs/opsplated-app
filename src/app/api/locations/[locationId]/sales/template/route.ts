import { SALES_TEMPLATE_CSV } from "@/server/services/sales";

export function GET() {
  return new Response(SALES_TEMPLATE_CSV, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="opsplated-sales-template.csv"' },
  });
}
