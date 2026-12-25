import type { Metadata } from "next";
import Link from "next/link";
import { MetricCell } from "@/components/MetricCell";
import { usd, weekLabel } from "@/lib/format";
import { can } from "@/server/access";
import { purchasingDashboard } from "@/server/services/reports";
import { requireLocationCtx } from "@/server/session";

export const metadata: Metadata = { title: "Reports" };

export default async function Reports({ params }: PageProps<"/l/[locationId]/reports">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "reports:read");
  if (!can(ctx, "reports:read")) return <div className="card">Reports are available to managers, owners and accountants.</div>;
  const dash = await purchasingDashboard(db, ctx, { weeks: 26 });
  return (
    <div className="stack">
      <div className="spread">
        <h1>Purchasing report</h1>
        <div className="row">
          <Link className="btn" href={`/l/${locationId}/reports/food-cost`}>Food cost</Link>
          {can(ctx, "reports:export") && <a className="btn secondary" href={`/api/locations/${locationId}/reports/purchasing?format=csv&weeks=26`}>Export CSV</a>}
        </div>
      </div>
      <div className="notice info small">
        <b>Definitions.</b> Food purchases: approved invoice lines in your food cost categories ({dash.location.cogsCategories.join(", ")}), minus credits, dated by delivery.
        Net food sales: approved sales after discounts and refunds, excluding tax, tips and gift cards. Purchasing ratio = purchases ÷ sales × 100.
        Rolling ratios add up purchases and sales across the weeks before dividing.
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Week</th><th className="num">Food purchases</th><th className="num">Net food sales</th><th className="num">Ratio</th><th className="num">4-wk</th><th className="num">8-wk</th><th className="num">12-wk</th></tr></thead>
          <tbody>
            {dash.weeks.map((w) => (
              <tr key={w.start}>
                <td><Link href={`/l/${locationId}/reports/week/${w.start}`}>{weekLabel(w.start, w.end)}</Link></td>
                <td className="num">{usd(w.purchases)}</td><td className="num">{usd(w.sales)}</td>
                <td className="num"><MetricCell metric={w.ratio} /></td><td className="num"><MetricCell metric={w.rolling4} /></td>
                <td className="num"><MetricCell metric={w.rolling8} /></td><td className="num"><MetricCell metric={w.rolling12} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">* partial: the week is in progress or some invoices aren&apos;t approved yet. Hover a value to see why.</p>
    </div>
  );
}
