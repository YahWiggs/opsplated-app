import Link from "next/link";
import { can } from "@/server/access";
import { purchasingDashboard } from "@/server/services/reports";
import { requireLocationCtx } from "@/server/session";
import { pct, usd, weekLabel } from "@/lib/format";
import { MetricCell } from "@/components/MetricCell";

export default async function Overview({ params }: PageProps<"/l/[locationId]">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const base = `/l/${locationId}`;

  if (!can(ctx.role, "reports:read")) {
    return (
      <div className="stack">
        <h1>Overview</h1>
        <div className="card stack">
          <p>Upload invoices as they arrive. A manager reviews and approves them.</p>
          <Link className="btn" href={`${base}/invoices`}>Upload an invoice</Link>
        </div>
      </div>
    );
  }

  const dash = await purchasingDashboard(db, ctx, { weeks: 12 });
  const lastComplete = dash.weeks.find((w) => !w.inProgress);
  const latestPeriod = dash.periods[0];
  // Stores that import multi-day POS periods (e.g. QU 15-day reports) see the latest period up top.
  const usePeriod = !!latestPeriod && (!lastComplete || lastComplete.misalignedWeeklyReports > 0 || lastComplete.sales === "0.00");
  const hasData = dash.periods.length > 0 || dash.weeks.some((w) => w.purchases !== "0.00" || (w.sales && w.sales !== "0.00"));

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>Overview</h1>
          <p className="muted">{dash.location.name} · business date {dash.today}</p>
        </div>
        <div className="row">
          <Link className="btn" href={`${base}/invoices`}>Upload invoice</Link>
          <Link className="btn secondary" href={`${base}/sales`}>Add sales</Link>
        </div>
      </div>

      {!hasData && (
        <div className="notice info">
          <b>Start here.</b> Upload your latest supplier invoice and your sales for the same week. Your purchasing ratio appears once both are approved.
        </div>
      )}
      {dash.reviewQueue > 0 && (
        <div className="notice warn">
          {dash.reviewQueue} invoice{dash.reviewQueue === 1 ? "" : "s"} waiting. <Link href={`${base}/invoices?status=open`}>Review now</Link>
        </div>
      )}

      <div className="cards">
        {usePeriod ? (
          <>
            <div className="card stat">
              <div className="label">Purchasing ratio, latest sales period</div>
              <MetricCell metric={latestPeriod.ratio} big />
              <div className="note">{weekLabel(latestPeriod.start, latestPeriod.end)}</div>
            </div>
            <div className="card stat">
              <div className="label">Food purchases, latest sales period</div>
              <div className="value">{usd(latestPeriod.purchases, 0)}</div>
              <div className="note">{latestPeriod.pendingInvoices ? `${latestPeriod.pendingInvoices} invoice(s) not approved` : "Approved invoices only"}</div>
            </div>
            <div className="card stat">
              <div className="label">Net food sales, latest sales period</div>
              <div className={`value ${latestPeriod.sales ? "" : "na"}`}>{usd(latestPeriod.sales, 0)}</div>
              <div className="note">Excludes tax, tips and gift cards</div>
            </div>
          </>
        ) : (
          <>
            <div className="card stat">
              <div className="label">Purchasing ratio, last full week</div>
              <MetricCell metric={lastComplete?.ratio} big />
              <div className="note">{lastComplete ? weekLabel(lastComplete.start, lastComplete.end) : "No complete week yet"}</div>
            </div>
            <div className="card stat">
              <div className="label">4-week purchasing ratio</div>
              <MetricCell metric={lastComplete?.rolling4} big />
              <div className="note">Total purchases ÷ total sales, 4 weeks</div>
            </div>
            <div className="card stat">
              <div className="label">Net food sales, last full week</div>
              <div className={`value ${lastComplete?.sales ? "" : "na"}`}>{usd(lastComplete?.sales ?? null, 0)}</div>
              <div className="note">{lastComplete?.missingSalesDates.length ? `${lastComplete.missingSalesDates.length} day(s) missing` : "Excludes tax, tips and gift cards"}</div>
            </div>
          </>
        )}
        <div className="card stat">
          <div className="label">Invoices to review</div>
          <div className="value">{dash.reviewQueue}</div>
          <div className="note"><Link href={`${base}/invoices?status=open`}>Open the queue</Link></div>
        </div>
      </div>

      <div className="notice info small">
        <b>Purchasing ratio is not food cost.</b> It compares what you bought to what you sold. Actual food cost needs complete inventory counts at the start and end of the period: see <Link href={`/l/${locationId}/reports/food-cost`}>Food cost</Link>.
        {dash.location.foodTargetPercent && <> Your food cost target is {pct(dash.location.foodTargetPercent)}.</>}
      </div>

      {dash.periods.length > 0 && (
        <section className="stack">
          <h2>Purchasing by sales period</h2>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Sales period</th><th className="num">Food purchases</th><th className="num">Net food sales</th><th className="num">Ratio</th><th>Coverage</th></tr>
              </thead>
              <tbody>
                {dash.periods.map((p) => (
                  <tr key={p.start}>
                    <td>{weekLabel(p.start, p.end)}</td>
                    <td className="num">{usd(p.purchases)}</td>
                    <td className="num">{usd(p.sales)}</td>
                    <td className="num"><MetricCell metric={p.ratio} /></td>
                    <td className="small">{p.pendingInvoices > 0 ? `${p.pendingInvoices} invoice(s) not approved` : <span className="pill ok">Complete</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">Your POS reports cover these dates as one block, so they are shown on their own dates and never split into weeks. Purchases are approved invoices delivered in the same dates.</p>
        </section>
      )}

      <section className="stack">
        <h2>Weekly purchasing</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Week</th>
                <th className="num">Food purchases</th>
                <th className="num">Net food sales</th>
                <th className="num">Ratio</th>
                <th className="num">4-wk</th>
                <th className="num">8-wk</th>
                <th className="num">12-wk</th>
                <th>Coverage</th>
              </tr>
            </thead>
            <tbody>
              {dash.weeks.map((w) => (
                <tr key={w.start}>
                  <td><Link href={`${base}/reports/week/${w.start}`}>{weekLabel(w.start, w.end)}</Link>{w.inProgress && <span className="pill" style={{ marginLeft: 6 }}>In progress</span>}</td>
                  <td className="num">{usd(w.purchases)}</td>
                  <td className="num">{usd(w.sales)}</td>
                  <td className="num"><MetricCell metric={w.ratio} /></td>
                  <td className="num"><MetricCell metric={w.rolling4} /></td>
                  <td className="num"><MetricCell metric={w.rolling8} /></td>
                  <td className="num"><MetricCell metric={w.rolling12} /></td>
                  <td className="small">
                    {w.missingSalesDates.length > 0 && <div>{w.missingSalesDates.length} day(s) without sales</div>}
                    {w.misalignedWeeklyReports > 0 && <div>Sales report spans more than this week (see sales periods)</div>}
                    {w.pendingInvoices > 0 && <div>{w.pendingInvoices} invoice(s) not approved</div>}
                    {!w.missingSalesDates.length && !w.misalignedWeeklyReports && !w.pendingInvoices && <span className="pill ok">Complete</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          Rolling ratios add up purchases and sales across the weeks, then divide. They are not an average of weekly percentages. A dash means the number is hidden because sales are missing or zero.
          Generated {new Date(dash.generatedAt).toLocaleString("en-US", { timeZone: dash.location.timezone })}.
        </p>
      </section>

      <div className="cards">
        <section className="card stack">
          <h3>Spend by category</h3>
          {dash.categorySpend.length === 0 ? <p className="muted">No approved invoices yet.</p> : (
            <table><tbody>{dash.categorySpend.map((c) => <tr key={c.category}><td style={{ textTransform: "capitalize" }}>{c.category}</td><td className="num">{usd(c.amount)}</td></tr>)}</tbody></table>
          )}
        </section>
        <section className="card stack">
          <h3>Spend by vendor</h3>
          {dash.vendorSpend.length === 0 ? <p className="muted">No approved invoices yet.</p> : (
            <table><tbody>{dash.vendorSpend.map((v) => <tr key={v.id}><td>{v.name}</td><td className="num">{usd(v.amount)}</td></tr>)}</tbody></table>
          )}
        </section>
      </div>
    </div>
  );
}
