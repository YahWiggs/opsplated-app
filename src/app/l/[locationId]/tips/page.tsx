import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate, startOfWeek } from "@/domain/calendar";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { addDays } from "@/domain/sales/sales";
import { shortDate, usd } from "@/lib/format";
import { can } from "@/server/access";
import { tipSplitInputs } from "@/server/services/labor";
import { listStaff } from "@/server/services/staff";
import { splitTips } from "@/domain/labor/tips";
import { daysBetweenInclusive } from "@/domain/sales/sales";
import { listTipPools, tipSummary } from "@/server/services/tips";
import { requireLocationCtx } from "@/server/session";
import { StaffList } from "./StaffList";

export const metadata: Metadata = { title: "Tips" };

function range(a: string, b: string) {
  return a === b ? shortDate(a) : `${shortDate(a)} – ${shortDate(b)}`;
}

export default async function Tips({ params, searchParams }: PageProps<"/l/[locationId]/tips">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, "labor:read");
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const thisWeek = startOfWeek(today, loc.weekStart);
  const presets = [
    { label: "This week", from: thisWeek, to: addDays(thisWeek, 6) },
    { label: "Last week", from: addDays(thisWeek, -7), to: addDays(thisWeek, -1) },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: today },
    { label: "Year to date", from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
  let from = typeof sp.from === "string" ? normalizeDate(sp.from) : null;
  let to = typeof sp.to === "string" ? normalizeDate(sp.to) : null;
  if (!from || !to || to < from) {
    from = addDays(thisWeek, -21);
    to = addDays(thisWeek, 6);
  }
  const [summary, pools, staff, est] = await Promise.all([
    tipSummary(db, ctx, { from, to }),
    listTipPools(db, ctx, { from, to }),
    listStaff(db, ctx, { includeInactive: true }),
    tipSplitInputs(db, ctx, from, to),
  ]);
  // Live estimate for the chosen dates: sales tips split by payroll hours. Nothing is saved until a manager saves a split.
  const withHours = staff.filter((s) => s.active && Number(est.hours.get(s.id) ?? 0) > 0);
  const estimate =
    Number(est.tips) > 0 && withHours.length
      ? splitTips(est.tips, "hours", withHours.map((s) => ({ staffId: s.id, hours: est.hours.get(s.id)! })))
          .map((r) => ({ ...r, name: withHours.find((s) => s.id === r.staffId)!.name }))
          .sort((a, b) => b.amount.comparedTo(a.amount))
      : [];
  const estTotalHours = withHours.reduce((n, s) => n + Number(est.hours.get(s.id)), 0);
  const canSave = daysBetweenInclusive(from, to) <= 62;
  const canManage = can(ctx.role, "labor:manage");
  const base = `/l/${locationId}/tips`;
  return (
    <div className="stack">
      <div className="spread">
        <h1>Tip tracker</h1>
        <Link className="btn secondary" href={`/l/${locationId}/labor`}>Labor</Link>
      </div>

      {canManage && (
        <div className="row">
          <Link className="btn" href={`${base}/new?kind=in_store`}>Split in-store tips</Link>
          <Link className="btn" href={`${base}/new?kind=catering`}>Split a catering tip</Link>
        </div>
      )}

      <form className="card row" style={{ alignItems: "end" }} method="get">
        <label className="field">From<input type="date" name="from" defaultValue={from} required /></label>
        <label className="field">To<input type="date" name="to" defaultValue={to} required /></label>
        <button className="btn secondary">Show</button>
        <span className="row small">
          {presets.map((p) => <Link key={p.label} href={`${base}?from=${p.from}&to=${p.to}`}>{p.label}</Link>)}
        </span>
      </form>

      <div className="cards">
        <div className="card stat"><div className="label">In-store tips (saved splits)</div><div className="value">{usd(summary.totals.inStore)}</div><div className="note">{range(from, to)}</div></div>
        <div className="card stat"><div className="label">Catering tips (saved splits)</div><div className="value">{usd(summary.totals.catering)}</div><div className="note">Split only with the staff on each order</div></div>
        <div className="card stat"><div className="label">Not paid out yet</div><div className={`value${Number(summary.totals.unpaid) ? "" : " na"}`}>{usd(summary.totals.unpaid)}</div><div className="note">Mark a split paid once the money is handed out</div></div>
      </div>

      <h2>Tips earned {range(from, to)}</h2>
      {estimate.length === 0 ? (
        <div className="card muted">
          {Number(est.tips) <= 0 ? "No tips in approved sales for these dates." : "No approved labor hours for these dates, so there is nothing to split by."}
        </div>
      ) : (
        <>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Name</th><th className="num">Hours</th><th className="num">Share of {usd(est.tips)}</th></tr></thead>
              <tbody>
                {estimate.map((r) => (
                  <tr key={r.staffId}><td>{r.name}</td><td className="num">{Number(r.hours).toFixed(2)}</td><td className="num"><b>{usd(r.amount.toFixed(2))}</b></td></tr>
                ))}
                <tr><td><b>Total</b></td><td className="num"><b>{estTotalHours.toFixed(2)}</b></td><td className="num"><b>{usd(est.tips)}</b></td></tr>
              </tbody>
            </table>
          </div>
          <p className="small muted">
            Tips from approved sales, split by hours from approved payroll.
            {(est.tipsEstimated || est.hoursEstimated) && " A sales report or payroll file that runs past these dates is counted by days, so some numbers are estimates."}
            {est.daysWithoutSales > 0 && ` ${est.daysWithoutSales} day${est.daysWithoutSales === 1 ? " has" : "s have"} no approved sales.`}
            {est.daysWithoutLabor > 0 && ` ${est.daysWithoutLabor} day${est.daysWithoutLabor === 1 ? " has" : "s have"} no approved payroll.`}
            {" "}Catering tips are not included; split those per order.
          </p>
          {canManage && canSave && <Link className="btn secondary" style={{ justifySelf: "start" }} href={`${base}/new?kind=in_store&start=${from}&end=${to}`}>Save this as a split to track payouts</Link>}
        </>
      )}

      <h2>Saved splits by person</h2>
      {summary.people.length === 0 ? (
        <div className="card muted">No saved splits for these dates.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Name</th><th className="num">In-store</th><th className="num">Hours</th><th className="num">Per hour</th><th className="num">Catering</th><th className="num">Total</th><th className="num">Unpaid</th></tr></thead>
            <tbody>
              {summary.people.map((p) => (
                <tr key={p.staffId}>
                  <td>{p.name}</td>
                  <td className="num">{usd(p.inStore)}</td>
                  <td className="num muted">{Number(p.inStoreHours) ? p.inStoreHours : ""}</td>
                  <td className="num muted">{p.perHour ? usd(p.perHour) : ""}</td>
                  <td className="num">{usd(p.catering)}{p.cateringOrders > 0 && <span className="muted small"> ({p.cateringOrders})</span>}</td>
                  <td className="num"><b>{usd(p.total)}</b></td>
                  <td className="num">{Number(p.unpaid) ? usd(p.unpaid) : <span className="muted">—</span>}</td>
                </tr>
              ))}
              <tr>
                <td><b>Total</b></td><td className="num"><b>{usd(summary.totals.inStore)}</b></td><td></td><td></td>
                <td className="num"><b>{usd(summary.totals.catering)}</b></td><td className="num"><b>{usd(summary.totals.total)}</b></td><td className="num"><b>{usd(summary.totals.unpaid)}</b></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <h2>Splits</h2>
      {pools.length === 0 ? (
        <div className="card muted">Nothing yet. {canManage && "Use the buttons above to split tips."}</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Dates</th><th>Type</th><th>Order / note</th><th className="num">Tips</th><th className="num">People</th><th>Status</th></tr></thead>
            <tbody>
              {pools.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`${base}/${p.id}`}>{range(p.startDate, p.endDate)}</Link></td>
                  <td>{p.kind === "catering" ? "Catering" : "In-store"}</td>
                  <td className="muted">{p.label ?? ""}</td>
                  <td className="num">{usd(p.totalTips)}</td>
                  <td className="num">{p.people}</td>
                  <td>{p.status === "paid" ? <span className="pill ok">Paid</span> : <span className="pill warn">Not paid</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <StaffList locationId={locationId} staff={staff.map((s) => ({ id: s.id, name: s.name, jobTitle: s.jobTitle, active: s.active }))} canManage={canManage} />
    </div>
  );
}
