import Link from "next/link";
import { notFound } from "next/navigation";
import { shortDate, usd } from "@/lib/format";
import { sum } from "@/domain/money";
import { can } from "@/server/access";
import { weekDetail } from "@/server/services/reports";
import { requireLocationCtx } from "@/server/session";

export default async function Week({ params }: PageProps<"/l/[locationId]/reports/week/[start]">) {
  const { locationId, start } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  if (!can(ctx.role, "reports:read") || !/^\d{4}-\d{2}-\d{2}$/.test(start)) notFound();
  const d = await weekDetail(db, ctx, start);
  const inScope = d.postings.filter((p) => (d.cogsCategories as string[]).includes(p.category));
  return (
    <div className="stack">
      <Link href={`/l/${locationId}/reports`} className="small">← Reports</Link>
      <h1>Week of {shortDate(d.start)} – {shortDate(d.end)}</h1>
      <h2>Purchases ({usd(sum(inScope.map((p) => p.amount)).toFixed(2))} in food cost categories)</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Date</th><th>Vendor</th><th>Invoice</th><th>Category</th><th>Type</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {d.postings.length === 0 && <tr><td colSpan={6} className="muted">No approved invoices this week.</td></tr>}
            {d.postings.map((p) => (
              <tr key={p.id} style={{ opacity: (d.cogsCategories as string[]).includes(p.category) ? 1 : 0.6 }}>
                <td>{shortDate(p.date)}</td><td>{p.vendorName ?? "—"}</td>
                <td><Link href={`/l/${locationId}/invoices/${p.invoiceId}`}>{p.invoiceNumber ?? "View"}</Link></td>
                <td style={{ textTransform: "capitalize" }}>{p.category}</td><td>{p.kind}</td><td className="num">{usd(p.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      
      <h2>Sales</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Period</th><th className="num">Net food</th><th className="num">Net beverage</th><th className="num">Net sales</th><th>Report</th></tr></thead>
          <tbody>
            {d.periods.length === 0 && <tr><td colSpan={5} className="muted">No approved sales this week.</td></tr>}
            {d.periods.map((p) => (
              <tr key={p.id}>
                <td>{p.granularity === "weekly" ? `Week ${shortDate(p.startDate)}–${shortDate(p.endDate)}` : shortDate(p.startDate)}</td>
                <td className="num">{usd(p.netFoodSales)}</td><td className="num">{usd(p.netBeverageSales)}</td><td className="num">{usd(p.netSales)}</td>
                <td><Link href={`/l/${locationId}/sales/${p.reportId}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
