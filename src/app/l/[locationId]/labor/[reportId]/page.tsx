import type { Metadata } from "next";
import Link from "next/link";
import { shortDate, StatusPill, usd } from "@/lib/format";
import { can } from "@/server/access";
import { DeleteRecordButton } from "@/components/DeleteRecordButton";
import { getLaborReport } from "@/server/services/labor";
import { requireLocationCtx } from "@/server/session";
import { RateInput } from "../RateInput";
import { LaborReportActions } from "./LaborReportActions";

export const metadata: Metadata = { title: "Labor file" };

function range(a: string, b: string) {
  return a === b ? shortDate(a) : `${shortDate(a)} – ${shortDate(b)}`;
}

export default async function LaborReport({ params }: PageProps<"/l/[locationId]/labor/[reportId]">) {
  const { locationId, reportId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "labor:read");
  const { report, entries, employees, salariedNotInFile, conflicts, sales, laborPercent, noOvertimeRate, taxes, laborCost } = await getLaborReport(db, ctx, reportId);
  const warnings = report.warnings ?? [];
  const canManage = can(ctx, "labor:manage");
  const editRates = canManage && (report.status === "needs_review" || report.status === "approved");
  const noRate = employees.filter((e) => e.missingPay > 0);
  return (
    <div className="stack">
      <div>
        <Link href={`/l/${locationId}/labor`} className="small">← Labor</Link>
        <h1>Labor {range(report.startDate, report.endDate)} <StatusPill status={report.status} /></h1>
        {can(ctx, "labor:manage") && (
          <DeleteRecordButton
            kind="labor"
            locationId={locationId}
            id={report.id}
            label="this labor report"
            approved={report.status === "approved"}
            redirectTo={`/l/${locationId}/labor`}
          />
        )}
      </div>

      <div className="cards">
        <div className="card stat"><div className="label">Labor cost</div><div className="value">{usd(laborCost)}</div><div className="note">{usd(report.totalPay)} wages{Number(taxes) > 0 && ` + ${usd(taxes)} employer taxes`}</div></div>
        <div className="card stat"><div className="label">Hours</div><div className="value">{Number(report.totalHours).toFixed(2)}</div><div className="note">{employees.length} people</div></div>
        <div className="card stat">
          <div className="label">Labor % of net sales</div>
          <div className={`value${laborPercent ? "" : " na"}`}>{laborPercent ? `${laborPercent}%` : "—"}</div>
          <div className="note">{sales.netSales ? `${usd(sales.netSales)} net sales${sales.missingDays ? `, ${sales.missingDays} days missing` : ""}` : "No approved sales for these dates"}</div>
        </div>
      </div>

      {warnings.length > 0 && (
        <details className="notice warn">
          <summary><b>{warnings.length} thing{warnings.length === 1 ? "" : "s"} to check</b></summary>
          <ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </details>
      )}
      {conflicts.length > 0 && (
        <div className="notice bad">
          <b>These dates overlap labor that is already approved.</b> Approving both would count the same wages twice.
          <ul>{conflicts.map((c) => <li key={c.id}>{range(c.startDate, c.endDate)}: {usd(c.totalPay)}</li>)}</ul>
        </div>
      )}

      {noRate.length > 0 && (
        <div className="notice warn">
          <b>{noRate.length === 1 ? `${noRate[0].name} has` : `${noRate.length} people have`} no pay rate, so their hours add no labor cost yet.</b>{" "}
          {editRates ? `Enter an hourly rate below. Pay is worked out as hours × rate, with overtime at ${noOvertimeRate ? "the regular rate" : "1.5×"}, and the rate is saved on the staff list for next time.` : "A manager can add their pay rates."}
        </div>
      )}

      {salariedNotInFile.length > 0 && (
        <div className="notice info">
          <b>{salariedNotInFile.join(", ")} {salariedNotInFile.length === 1 ? "is" : "are"} on salary but not in this file,</b> so {salariedNotInFile.length === 1 ? "that salary isn't" : "those salaries aren't"} in this labor cost.
        </div>
      )}

      <h2>By person</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Name</th><th>Job</th><th className="num">Rows</th><th className="num">Hours</th><th className="num">Overtime</th><th className="num">Rate</th><th className="num">Wages</th></tr></thead>
          <tbody>
            {employees.map((e) => (
              <tr key={e.name}>
                <td>{e.name}</td>
                <td className="muted">{e.jobTitle ?? ""}</td>
                <td className="num">{e.rows}</td>
                <td className="num">{Number(e.hours).toFixed(2)}</td>
                <td className="num">{Number(e.overtime) ? Number(e.overtime).toFixed(2) : ""}</td>
                <td className="num">
                  {e.salaried ? (
                    <span title="Their salary for these dates, whatever hours or pay the file shows">Salary</span>
                  ) : e.rateSource === "file" ? (
                    <span title="Rate from the file">{usd(e.rate)}</span>
                  ) : editRates ? (
                    <RateInput locationId={locationId} who={{ name: e.name }} rate={e.rate} label={`Hourly rate for ${e.name}`} />
                  ) : (
                    <span className="muted">{e.rate ? usd(e.rate) : "—"}</span>
                  )}
                </td>
                <td className="num">{usd(e.pay)}{e.missingPay > 0 && <span className="pill warn" style={{ marginLeft: 6 }} title="No pay in the file and no pay rate">No rate</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <details>
        <summary><b>All {entries.length} rows</b></summary>
        <div className="tablewrap" style={{ marginTop: 8 }}>
          <table>
            <thead><tr><th>Row</th><th>Name</th><th>Date</th><th className="num">Regular</th><th className="num">Overtime</th><th className="num">Rate</th><th className="num">Pay</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="muted small">{e.sourceRow}</td>
                  <td>{e.employeeName}</td>
                  <td>{range(e.startDate, e.endDate)}</td>
                  <td className="num">{Number(e.regularHours).toFixed(2)}</td>
                  <td className="num">{Number(e.overtimeHours) ? Number(e.overtimeHours).toFixed(2) : ""}</td>
                  <td className="num muted">{e.payFromSalary ? "Salary" : usd(e.hourlyRate)}</td>
                  <td className="num">{usd(e.totalPay)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {report.status === "needs_review" && canManage && (
        <LaborReportActions locationId={locationId} reportId={report.id} version={report.version} hasConflicts={conflicts.length > 0} />
      )}
    </div>
  );
}
