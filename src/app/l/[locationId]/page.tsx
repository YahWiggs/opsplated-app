import Link from "next/link";
import { can } from "@/server/access";
import { navAccess } from "@/server/navAccess";
import { purchasingDashboard } from "@/server/services/reports";
import { locationToday } from "@/server/services/ops";
import { myClock } from "@/server/services/timeClock";
import { requireLocationCtx } from "@/server/session";
import { pct, usd, weekLabel } from "@/lib/format";
import { MetricCell } from "@/components/MetricCell";
import { changeVs, overviewKpis, TopItem } from "@/server/services/overview";
import type { SerializedMetric } from "@/server/services/reports";
import { ClockCard } from "./schedule/hours/ClockCard";

function Money({ v, ytd, cents }: { v: string | null | undefined; ytd?: boolean; cents?: boolean }) {
  if (v === null || v === undefined) return <div className="v na">—</div>;
  return <div className={`v ${ytd ? "ytd" : ""}`}>{usd(v, cents ? 2 : 0)}</div>;
}

function Pct({ m, ytd }: { m: SerializedMetric | undefined; ytd?: boolean }) {
  const title = m?.warnings.join(" ") || undefined;
  if (!m || m.value === null) return <div className="v na" title={title}>—</div>;
  return <div className={`v ${ytd ? "ytd" : ""}`} title={title}>{m.value}%{m.status === "partial" ? "*" : ""}</div>;
}

/** Week vs YTD. Ratios compare in percentage points (lower is better); money in percent. */
function Change({ week, base, higherIsBetter, points }: { week: string | null | undefined; base: string | null | undefined; higherIsBetter?: boolean; points?: boolean }) {
  if (points) {
    if (week == null || base == null) return null;
    const d = Number(week) - Number(base);
    const tone = Math.abs(d) < 0.05 ? "" : d < 0 ? "ok" : "bad";
    return <span className={`pill ${tone}`}>{d > 0 ? "+" : ""}{d.toFixed(1)} pts vs YTD</span>;
  }
  const c = changeVs(week, base);
  if (c === null) return null;
  const n = Number(c);
  const tone = higherIsBetter === undefined || Math.abs(n) < 0.05 ? "" : (n > 0) === higherIsBetter ? "ok" : "bad";
  return <span className={`pill ${tone}`}>{n > 0 ? "+" : ""}{c}% vs YTD</span>;
}

function TopList({ title, items }: { title: string; items: TopItem[] }) {
  return (
    <div>
      <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{title}</div>
      {items.length === 0 ? <p className="muted small">No item sales for these dates.</p> : (
        <table>
          <tbody>
            {items.map((i, n) => (
              <tr key={i.name}>
                <td className="muted" style={{ width: 20 }}>{n + 1}</td>
                <td>{i.name}{!i.linked && <div className="muted small">Not linked</div>}</td>
                <td className="num">{Number(i.quantity).toLocaleString("en-US")}{i.netSales && <div className="muted small">{usd(i.netSales, 0)}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default async function Overview({ params }: PageProps<"/l/[locationId]">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const base = `/l/${locationId}`;

  if (!can(ctx, "reports:read")) {
    const a = navAccess(ctx);
    const [clock, { loc }] = await Promise.all([myClock(db, ctx), locationToday(db, ctx)]);
    const links = [
      a.temps && { href: `${base}/kitchen/temps`, title: "Take temps", note: "Log today's temp checks." },
      a.kitchen && { href: `${base}/kitchen`, title: "Kitchen", note: "Prep, checklists, schedule and more." },
      a.count && { href: `${base}/inventory/counts`, title: "Count inventory", note: "Start or continue a count." },
      a.invoiceUpload && { href: `${base}/invoices`, title: "Upload an invoice", note: "Snap it when the delivery arrives." },
      a.sales && { href: `${base}/sales`, title: "Sales", note: "Import or enter sales." },
      a.labor && { href: `${base}/labor`, title: "Labor and tips", note: "Labor files and tip splits." },
      a.team && { href: `${base}/team`, title: "Team", note: "Logins and what each role can see." },
    ].filter((l): l is { href: string; title: string; note: string } => Boolean(l));
    return (
      <div className="stack">
        <h1>Home</h1>
        {clock && <ClockCard locationId={locationId} timezone={loc.timezone} clock={clock} />}
        {links.length ? (
          <div className="cards">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className="card stat" style={{ textDecoration: "none" }}>
                <div className="value" style={{ fontSize: 24 }}>{l.title}</div>
                <div className="note">{l.note}</div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="card">Your login doesn&apos;t have any sections turned on yet. Ask an owner or manager to set it up.</div>
        )}
      </div>
    );
  }

  const [dash, kpi] = await Promise.all([purchasingDashboard(db, ctx, { weeks: 12 }), overviewKpis(db, ctx)]);
  const hasData = dash.periods.length > 0 || dash.weeks.some((w) => w.purchases !== "0.00" || (w.sales && w.sales !== "0.00"));
  const { week, ytd } = kpi;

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

      <div className="small muted">
        <b>Past week</b> {weekLabel(week.start, week.end)}
        {ytd && <> · <b>Year to date</b> {weekLabel(ytd.start, ytd.end)}{ytd.start !== kpi.yearStart && " (first to last day with sales)"}</>}
      </div>
      {!week.isLatestFullWeek && (
        <div className="notice warn small">
          Sales for {weekLabel(week.latestFullWeek.start, week.latestFullWeek.end)} aren&apos;t uploaded yet, so &quot;past week&quot; shows the latest full week with sales. <Link href={`${base}/sales`}>Add sales</Link>
        </div>
      )}

      <div className="cards">
        <div className="card stat">
          <div className="label">Net sales</div>
          <div className="compare">
            <div><div className="k">Past week</div><Money v={week.netSales} /></div>
            <div><div className="k">YTD avg / week</div><Money v={ytd?.weeklyNetSales} ytd /></div>
          </div>
          <div className="note"><Change week={week.netSales} base={ytd?.weeklyNetSales} higherIsBetter /> {ytd?.netSales && <>YTD total {usd(ytd.netSales, 0)}</>}</div>
          {week.estimated && <div className="note">Estimate: spread from a longer sales report</div>}
        </div>
        <div className="card stat">
          <div className="label">Purchasing ratio</div>
          <div className="compare">
            <div><div className="k">Past week</div><Pct m={week.ratio} /></div>
            <div><div className="k">YTD</div><Pct m={ytd?.ratio} ytd /></div>
          </div>
          <div className="note"><Change week={week.ratio.value} base={ytd?.ratio.value} points /> {dash.location.foodTargetPercent && <>Target {pct(dash.location.foodTargetPercent)}</>}</div>
          {week.pendingInvoices > 0 && <div className="note">{week.pendingInvoices} invoice(s) that week not approved</div>}
        </div>
        <div className="card stat">
          <div className="label">Food purchases</div>
          <div className="compare">
            <div><div className="k">Past week</div><Money v={week.foodPurchases} /></div>
            <div><div className="k">YTD avg / week</div><Money v={ytd?.weeklyFoodPurchases} ytd /></div>
          </div>
          <div className="note"><Change week={week.foodPurchases} base={ytd?.weeklyFoodPurchases} /> {ytd && <>YTD total {usd(ytd.foodPurchases, 0)}</>}</div>
        </div>
        <div className="card stat">
          <div className="label">Average check</div>
          <div className="compare">
            <div><div className="k">Past week</div><Money v={week.averageCheck} cents /></div>
            <div><div className="k">YTD</div><Money v={ytd?.averageCheck} cents ytd /></div>
          </div>
          <div className="note"><Change week={week.averageCheck} base={ytd?.averageCheck} higherIsBetter /> {week.checks && <>{Number(week.checks).toLocaleString("en-US")} checks</>}</div>
        </div>
      </div>

      <div className="cards">
        <section className="card stack">
          <h3>Average check</h3>
          {!kpi.hasCheckCounts ? (
            <p className="muted small">
              Average check needs the number of checks (orders) for each sales period. Add a <code>check_count</code> column to your sales file, or enter it when you add sales by hand. QU Summary Reports are read automatically (Checks → Total Checks Count). Reports uploaded before this was added can be filled from <Link href={`${base}/sales`}>Sales</Link>.
            </p>
          ) : (
            <>
              <table>
                <thead><tr><th>Week</th><th className="num">Avg check</th><th className="num">Checks</th></tr></thead>
                <tbody>
                  {kpi.checkTrend.map((w) => (
                    <tr key={w.start}><td>{weekLabel(w.start, w.end)}</td><td className="num">{usd(w.averageCheck)}{w.estimated ? "*" : ""}</td><td className="num">{w.checks ? Number(w.checks).toLocaleString("en-US") : "—"}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">Net sales ÷ number of checks, before tax and tips. YTD {usd(ytd?.averageCheck ?? null)}. * spread from a sales report covering more than that week.</p>
            </>
          )}
        </section>
        <section className="card stack">
          <h3>Top 5 selling items</h3>
          {!kpi.topItems.hasItemSales ? (
            <p className="muted small">Upload item sales (product mix) to see your best sellers. <Link href={`${base}/sales/items`}>Item sales</Link></p>
          ) : (
            <div className="grid2">
              <TopList title={`Past week${kpi.topItems.weekEstimated ? "*" : ""}`} items={kpi.topItems.week} />
              <TopList title="Year to date" items={kpi.topItems.ytd} />
            </div>
          )}
          {kpi.topItems.hasItemSales && <p className="small muted">Ranked by units sold. Build lines like bread, cheese, toppings and sauces (under $1 a unit on average) and modifiers are left out.{kpi.topItems.weekEstimated && " * Past week is spread from an item sales export that covers more than that week."}</p>}
        </section>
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
                    {w.estimatedFromPeriods > 0 && <div><span className="pill warn">Estimate</span> sales spread by day from a longer report</div>}
                    {w.pendingInvoices > 0 && <div>{w.pendingInvoices} invoice(s) not approved</div>}
                    {!w.missingSalesDates.length && !w.estimatedFromPeriods && !w.pendingInvoices && <span className="pill ok">Complete</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          Weeks marked Estimate take sales from a report that covers more than one week (like a 15-day POS report), spread evenly across its days; upload sales that match your weeks for exact numbers.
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
          {dash.vendorSpend.every((v) => Number(v.amount) === 0) ? <p className="muted">No approved invoices yet.</p> : (
            <table><tbody>{dash.vendorSpend.map((v) => <tr key={v.id}><td>{v.name}</td><td className="num">{usd(v.amount)}</td></tr>)}</tbody></table>
          )}
        </section>
      </div>
    </div>
  );
}
