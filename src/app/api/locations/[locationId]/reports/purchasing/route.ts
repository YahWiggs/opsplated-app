import { getDb } from "@/db/client";
import { audit } from "@/server/access";
import { withLocationApi } from "@/server/api";
import { purchasingDashboard } from "@/server/services/reports";

function csvCell(v: string | number | null) {
  const s = v === null ? "" : String(v);
  // Guard against spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function GET(req: Request, { params }: RouteContext<"/api/locations/[locationId]/reports/purchasing">) {
  const { locationId } = await params;
  const url = new URL(req.url);
  const weeks = Number(url.searchParams.get("weeks") ?? 12);
  const format = url.searchParams.get("format") ?? "json";
  return withLocationApi(locationId, format === "csv" ? "reports:export" : "reports:read", async (ctx) => {
    const db = getDb();
    const dash = await purchasingDashboard(db, ctx, { weeks });
    if (format !== "csv") return dash;
    await audit(db, ctx, "report.exported", "report", "purchasing", { weeks });
    const header = ["week_start", "week_end", "food_purchases", "net_food_sales", "purchasing_ratio_pct", "rolling_4wk_pct", "rolling_8wk_pct", "rolling_12wk_pct", "days_missing_sales", "invoices_pending", "in_progress"];
    const lines = dash.weeks.map((w) =>
      [w.start, w.end, w.purchases, w.sales, w.ratio.value, w.rolling4.value, w.rolling8.value, w.rolling12.value, w.missingSalesDates.length, w.pendingInvoices, w.inProgress ? "yes" : "no"].map(csvCell).join(","),
    );
    const body = [`# OpsPlated purchasing report, ${dash.location.name}, generated ${dash.generatedAt}. Purchasing ratio is not food cost.`, header.join(","), ...lines].join("\n") + "\n";
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="purchasing-${dash.today}.csv"` } });
  });
}
