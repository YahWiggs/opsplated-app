import { ITEM_SALES_TEMPLATE_CSV } from "@/server/services/itemSales";

export function GET() {
  return new Response(ITEM_SALES_TEMPLATE_CSV, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="opsplated-item-sales-template.csv"' },
  });
}
