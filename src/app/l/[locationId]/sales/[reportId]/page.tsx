import type { Metadata } from "next";
import Link from "next/link";
import { StatusPill, shortDate, usd, periodLabel } from "@/lib/format";
import { can } from "@/server/access";
import { DeleteRecordButton } from "@/components/DeleteRecordButton";
import { canOfferSalesDelete, getSalesReport } from "@/server/services/sales";
import { requireLocationCtx } from "@/server/session";
import { SalesReportActions } from "./SalesReportActions";

export const metadata: Metadata = { title: "Sales report" };

const KIND: Record<string, string> = {
  same_period: "The same period is already approved.",
  daily_inside_weekly: "A weekly or multi-day report already covers this day.",
  weekly_covers_daily: "Daily reports already cover days in this period.",
  partial: "Overlaps an approved report.",
};

export default async function SalesReport({ params }: PageProps<"/l/[locationId]/sales/[reportId]">) {
  const { locationId, reportId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["sales:import", "sales:approve", "reports:read"]);
  const { report, periods, conflicts, comparisons, uncoveredAfterReplace } = await getSalesReport(db, ctx, reportId);
  const warnings = (report.warnings as string[] | null) ?? [];
  return (
    <div className="stack">
      <div>
        <Link href={`/l/${locationId}/sales`} className="small">← Sales</Link>
        <h1>Sales {shortDate(report.startDate)}{report.endDate !== report.startDate && ` – ${shortDate(report.endDate)}`} <StatusPill status={report.status} /></h1>
        {canOfferSalesDelete(ctx, report.status, report.createdBy) && (
          <DeleteRecordButton
            kind="sales"
            locationId={locationId}
            id={report.id}
            label="this sales report"
            approved={report.status === "approved"}
            redirectTo={`/l/${locationId}/sales`}
          />
        )}
      </div>
      {warnings.length > 0 && <div className="notice warn"><b>Check these:</b><ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
      {conflicts.length > 0 && (
        <div className="notice bad">
          <b>These dates overlap sales that are already approved.</b> Approving both would count the same sales twice, so you need to choose.
          <ul>{conflicts.map((c, i) => <li key={i}>{shortDate(c.incoming.startDate)}{c.incoming.endDate !== c.incoming.startDate && `–${shortDate(c.incoming.endDate)}`}: {KIND[c.kind]}</li>)}</ul>
          <p className="small" style={{ marginBottom: 0 }}>
            Replacing turns off the old report for its whole date range (it is kept for the record, never deleted, and never added to the new numbers).
            {uncoveredAfterReplace.length === 0
              ? " This upload covers every day of the old report, so no days are left without sales."
              : <> These days of the old report are not in this upload and will show no sales until you upload them too: <b>{uncoveredAfterReplace.map((r) => (r.startDate === r.endDate ? shortDate(r.startDate) : `${shortDate(r.startDate)}–${shortDate(r.endDate)}`)).join(", ")}</b>.</>}
          </p>
        </div>
      )}
      {comparisons.length > 0 && (
        <div className="card stack">
          <h3>Period vs daily check</h3>
          <table>
            <thead><tr><th>Period</th><th className="num">Period total</th><th className="num">Days ({"sum"})</th><th className="num">Difference</th><th></th></tr></thead>
            <tbody>{comparisons.map((c, i) => (
              <tr key={i}><td>{c.week}</td><td className="num">{usd(c.weekNetSales)}</td><td className="num">{usd(c.daysSum)} <span className="muted small">({c.daysPresent} days)</span></td><td className="num">{usd(c.difference)}</td><td>{c.matches ? <span className="pill ok">Matches</span> : <span className="pill bad">Differs</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Period</th><th className="num">Net food</th><th className="num">Net beverage</th><th className="num">Other</th><th className="num">Net sales</th><th className="num">Discounts</th><th className="num">Refunds</th><th className="num">Tax</th><th className="num">Tips</th><th className="num">Gift cards</th><th className="num">Checks</th></tr></thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.id}>
                <td>{periodLabel(p)}</td>
                <td className="num">{usd(p.netFoodSales)}</td><td className="num">{usd(p.netBeverageSales)}</td><td className="num">{usd(p.netOtherSales)}</td>
                <td className="num"><b>{usd(p.netSales)}</b></td><td className="num">{usd(p.discounts)}</td><td className="num">{usd(p.refunds)}</td>
                <td className="num muted">{usd(p.tax)}</td><td className="num muted">{usd(p.tips)}</td><td className="num muted">{usd(p.giftCardSold)}</td><td className="num">{p.checkCount ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.status === "needs_review" && can(ctx, "sales:approve") && (
        <SalesReportActions locationId={locationId} reportId={report.id} version={report.version} hasConflicts={conflicts.length > 0} />
      )}
    </div>
  );
}
