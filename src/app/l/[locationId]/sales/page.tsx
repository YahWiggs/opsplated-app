import type { Metadata } from "next";
import Link from "next/link";
import { Uploader } from "@/components/Uploader";
import { StatusPill, shortDate } from "@/lib/format";
import { can } from "@/server/access";
import { DeleteRecordButton } from "@/components/DeleteRecordButton";
import { canOfferSalesDelete, countPeriodsMissingChecks, listSalesReports } from "@/server/services/sales";
import { BackfillChecks } from "./BackfillChecks";
import { requireLocationCtx } from "@/server/session";
import { ManualSalesForm } from "./ManualSalesForm";

export const metadata: Metadata = { title: "Sales" };

export default async function Sales({ params }: PageProps<"/l/[locationId]/sales">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["sales:import", "sales:approve", "reports:read"]);
  const reports = await listSalesReports(db, ctx);
  const canImport = can(ctx, "sales:import");
  const missingChecks = canImport ? await countPeriodsMissingChecks(db, ctx) : 0;
  return (
    <div className="stack">
      <div className="spread">
        <h1>Sales</h1>
        <Link className="btn secondary" href={`/l/${locationId}/sales/items`}>Item sales (product mix)</Link>
      </div>
      {missingChecks > 0 && <BackfillChecks locationId={locationId} missing={missingChecks} />}
      {canImport ? (
        <>
          <Uploader
            endpoint={`/api/locations/${locationId}/sales`}
            accept=".csv,.xlsx"
            label="Upload a sales summary (daily, weekly, or a QU Summary / Summary By Date Report)"
            next={{ key: "report", prefix: `/l/${locationId}/sales` }}
          />
          <p className="small muted">
            Use the <a href={`/api/locations/${locationId}/sales/template`}>OpsPlated sales template (CSV)</a>. One row per day, or one row per week with a start and end date. Fill in check_count (number of checks or orders) to see average check.
            QU POS: export the Summary Report as CSV and upload it as is. It imports as one period for its date range. The Summary By Date Report imports each day on its own, which gives exact daily tips for the tip tracker. If it covers days already uploaded as a Summary Report, you will be asked to replace the old report, so nothing is counted twice.
            Weekly and multi-day totals stay as one block. We never split them into days. For exact weekly numbers on the Overview, run the QU Summary Report one week at a time, matching your week start day in Settings.
          </p>
          <ManualSalesForm locationId={locationId} />
        </>
      ) : (
        <p className="muted">A manager adds sales reports.</p>
      )}
      <h2>Reports</h2>
      {reports.length === 0 ? <div className="card muted">No sales reports yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Status</th><th>Period</th><th>Source</th><th>Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td><StatusPill status={r.status} /></td>
                  <td><Link href={`/l/${locationId}/sales/${r.id}`}>{r.startDate === r.endDate ? shortDate(r.startDate) : `${shortDate(r.startDate)} – ${shortDate(r.endDate)}`}</Link></td>
                  <td>{r.source === "csv" ? "File" : r.source === "manual" ? "Typed in" : "QU POS"}</td>
                  <td className="small muted">{r.createdAt.toLocaleDateString("en-US")}</td>
                  <td>
                    {canOfferSalesDelete(ctx, r.status, r.createdBy) && (
                      <DeleteRecordButton
                        kind="sales"
                        locationId={locationId}
                        id={r.id}
                        label={`sales for ${r.startDate === r.endDate ? shortDate(r.startDate) : `${shortDate(r.startDate)} – ${shortDate(r.endDate)}`}`}
                        approved={r.status === "approved"}
                        compact
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
