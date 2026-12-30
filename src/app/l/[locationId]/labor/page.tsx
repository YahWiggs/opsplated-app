import type { Metadata } from "next";
import Link from "next/link";
import { shortDate, StatusPill, usd } from "@/lib/format";
import { can } from "@/server/access";
import { DeleteRecordButton } from "@/components/DeleteRecordButton";
import { laborSummary, listLaborReports } from "@/server/services/labor";
import { listStaff } from "@/server/services/staff";
import { requireLocationCtx } from "@/server/session";
import { LaborUpload } from "./LaborUpload";
import { RateInput } from "./RateInput";

export const metadata: Metadata = { title: "Labor" };

function range(a: string, b: string) {
  return a === b ? shortDate(a) : `${shortDate(a)} – ${shortDate(b)}`;
}

export default async function Labor({ params }: PageProps<"/l/[locationId]/labor">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "labor:read");
  const [summary, reports, staff] = await Promise.all([laborSummary(db, ctx), listLaborReports(db, ctx), listStaff(db, ctx)]);
  const withRate = staff.filter((s) => s.hourlyRate !== null || s.salaryAmount !== null).length;
  const canManage = can(ctx, "labor:manage");
  const target = summary.target ? Number(summary.target) : null;
  const latest = summary.rows[0];
  return (
    <div className="stack">
      <div className="spread">
        <h1>Labor</h1>
        <Link className="btn secondary" href={`/l/${locationId}/tips`}>Tip tracker</Link>
      </div>

      {latest && (
        <div className="cards">
          <div className="card stat">
            <div className="label">Labor cost · {range(latest.startDate, latest.endDate)}</div>
            <div className="value">{usd(latest.laborCost, 0)}</div>
            <div className="note">{latest.hours} hours{Number(latest.employerTaxes) > 0 && `, includes ${usd(latest.employerTaxes)} employer taxes`}</div>
          </div>
          <div className="card stat">
            <div className="label">Labor % of net sales</div>
            <div className={`value${latest.laborPercent ? "" : " na"}`}>
              {latest.laborPercent ? `${latest.laborPercent}%` : "—"}
              {latest.laborPercent && latest.partial && <span className="pill warn" style={{ marginLeft: 8, verticalAlign: "middle" }}>Partial</span>}
            </div>
            <div className="note">{latest.salesNote ?? (target ? `Target ${target}%` : "Set a labor target in Settings")}</div>
          </div>
        </div>
      )}

      {canManage ? (
        <>
          <LaborUpload locationId={locationId} />
          <p className="small muted">
            Upload the CSV or Excel export from your POS, scheduling or payroll app. We look for columns like Employee, Date, Hours (or Clock In and Clock Out), Rate and Gross Pay, and skip total rows.
            Or use the <a href={`/api/locations/${locationId}/labor/template`}>OpsPlated labor template (CSV)</a>. Each file is checked before it counts, and a file whose dates overlap approved labor has to replace it, so nothing is counted twice.
          </p>
        </>
      ) : (
        <p className="muted">A manager uploads labor files.</p>
      )}

      <h2>Labor cost by period</h2>
      {summary.rows.length === 0 ? (
        <div className="card muted">No approved labor yet.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Period</th><th className="num">Hours</th><th className="num">Wages</th><th className="num">Employer taxes</th><th className="num">Labor cost</th><th className="num">Net sales</th><th className="num">Labor %</th></tr>
            </thead>
            <tbody>
              {summary.rows.map((r) => {
                const over = target !== null && r.laborPercent !== null && Number(r.laborPercent) > target;
                return (
                  <tr key={r.id}>
                    <td><Link href={`/l/${locationId}/labor/${r.id}`}>{range(r.startDate, r.endDate)}</Link></td>
                    <td className="num">{r.hours}</td>
                    <td className="num">{usd(r.pay)}</td>
                    <td className="num muted">{usd(r.employerTaxes)}</td>
                    <td className="num"><b>{usd(r.laborCost)}</b></td>
                    <td className="num">{usd(r.netSales)}</td>
                    <td className="num" title={r.salesNote ?? undefined}>
                      {r.laborPercent ? <span className={over ? "pill bad" : undefined}>{r.laborPercent}%{r.partial ? "*" : ""}</span> : <span className="muted">—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">Labor % uses approved sales that fall inside the same dates. * means some days in the period have no approved sales, so the % is too high.</p>

      {canManage && staff.length > 0 && (
        <details className="card" open={withRate < staff.length}>
          <summary><b>Pay rates</b> <span className="muted small">({withRate} of {staff.length} set)</span></summary>
          <p className="small muted">Some labor files, like a Labor Summary of shifts, have hours but no pay. Their wages are worked out from these rates: hours × rate, with overtime at {summary.noOvertimeRate ? "the regular rate" : "1.5×"}. People on salary cost their salary for the file&apos;s dates instead, whatever hours or pay the file shows. Changing a rate or salary updates every labor file that uses it. {summary.noOvertimeRate ? "Otherwise, pay that comes from the file itself is kept, minus any extra overtime pay, because No overtime rate is on in Settings." : "Otherwise, pay that comes from the file itself is never changed."}</p>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Name</th><th>Job</th><th className="num">Pay</th></tr></thead>
              <tbody>
                {staff.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td className="muted">{s.jobTitle ?? ""}</td>
                    <td className="num">
                      {s.salaryAmount !== null ? (
                        <Link href={`/l/${locationId}/schedule/employees/${s.id}`} title="Change their salary on their employee page">{usd(s.salaryAmount)}/{s.salaryPeriod === "year" ? "yr" : "wk"} salary</Link>
                      ) : (
                        <RateInput locationId={locationId} who={{ staffId: s.id }} rate={s.hourlyRate} label={`Hourly rate for ${s.name}`} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <h2>Uploaded files</h2>
      {reports.length === 0 ? (
        <div className="card muted">No labor files yet.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Status</th><th>Period</th><th className="num">Hours</th><th className="num">Wages</th><th>Added</th>{canManage && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td><StatusPill status={r.status} /></td>
                  <td><Link href={`/l/${locationId}/labor/${r.id}`}>{range(r.startDate, r.endDate)}</Link></td>
                  <td className="num">{Number(r.totalHours).toFixed(2)}</td>
                  <td className="num">{usd(r.totalPay)}</td>
                  <td className="small muted">{r.createdAt.toLocaleDateString("en-US")}</td>
                  {canManage && (
                    <td>
                      <DeleteRecordButton kind="labor" locationId={locationId} id={r.id} label={`labor for ${range(r.startDate, r.endDate)}`} approved={r.status === "approved"} compact />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
