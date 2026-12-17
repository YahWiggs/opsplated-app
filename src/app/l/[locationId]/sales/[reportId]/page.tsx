import type { Metadata } from "next";
import Link from "next/link";
import { StatusPill, shortDate, usd } from "@/lib/format";
import { can } from "@/server/access";
import { getSalesReport } from "@/server/services/sales";
import { requireLocationCtx } from "@/server/session";
import { SalesReportActions } from "./SalesReportActions";

export const metadata: Metadata = { title: "Sales report" };

const KIND: Record<string, string> = {
  same_period: "The same period is already approved.",
  daily_inside_weekly: "A weekly report already covers this day.",
  weekly_covers_daily: "Daily reports already cover days in this week.",
  partial: "Overlaps an approved report.",
};

export default async function SalesReport({ params }: PageProps<"/l/[locationId]/sales/[reportId]">) {
  const { locationId, reportId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { report, periods, conflicts, comparisons } = await getSalesReport(db, ctx, reportId);
  const warnings = (report.warnings as string[] | null) ?? [];
  return (
    <div className="stack">
      <div>
        <Link href={`/l/${locationId}/sales`} className="small">← Sales</Link>
        <h1>Sales {shortDate(report.startDate)}{report.endDate !== report.startDate && ` – ${shortDate(report.endDate)}`} <StatusPill status={report.status} /></h1>
      </div>
      {warnings.length > 0 && <div className="notice warn"><b>Check these:</b><ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
      {conflicts.length > 0 && (
        <div className="notice bad">
          <b>These dates overlap sales that are already approved.</b> Approving both would count the same sales twice, so you need to choose.
          <ul>{conflicts.map((c, i) => <li key={i}>{shortDate(c.incoming.startDate)}{c.incoming.endDate !== c.incoming.startDate && `–${shortDate(c.incoming.endDate)}`}: {KIND[c.kind]}</li>)}</ul>
        </div>
      )}
      {comparisons.length > 0 && (
        <div className="card stack">
          <h3>Weekly vs daily check</h3>
          <table>
            <thead><tr><th>Week</th><th className="num">Weekly total</th><th className="num">Days ({"sum"})</th><th className="num">Difference</th><th></th></tr></thead>
            <tbody>{comparisons.map((c, i) => (
              <tr key={i}><td>{c.week}</td><td className="num">{usd(c.weekNetSales)}</td><td className="num">{usd(c.daysSum)} <span className="muted small">({c.daysPresent} days)</span></td><td className="num">{usd(c.difference)}</td><td>{c.matches ? <span className="pill ok">Matches</span> : <span className="pill bad">Differs</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Period</th><th className="num">Net food</th><th className="num">Net beverage</th><th className="num">Other</th><th className="num">Net sales</th><th className="num">Discounts</th><th className="num">Refunds</th><th className="num">Tax</th><th className="num">Tips</th><th className="num">Gift cards</th></tr></thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.id}>
                <td>{p.granularity === "weekly" ? `Week ${shortDate(p.startDate)}–${shortDate(p.endDate)}` : shortDate(p.startDate)}</td>
                <td className="num">{usd(p.netFoodSales)}</td><td className="num">{usd(p.netBeverageSales)}</td><td className="num">{usd(p.netOtherSales)}</td>
                <td className="num"><b>{usd(p.netSales)}</b></td><td className="num">{usd(p.discounts)}</td><td className="num">{usd(p.refunds)}</td>
                <td className="num muted">{usd(p.tax)}</td><td className="num muted">{usd(p.tips)}</td><td className="num muted">{usd(p.giftCardSold)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.status === "needs_review" && can(ctx.role, "sales:approve") && (
        <SalesReportActions locationId={locationId} reportId={report.id} version={report.version} hasConflicts={conflicts.length > 0} />
      )}
    </div>
  );
}
