import type { Metadata } from "next";
import Link from "next/link";
import { shortDate, usd } from "@/lib/format";
import { foodCostPeriods, SerializedMetric } from "@/server/services/foodCost";
import { requireLocationCtx } from "@/server/session";

export const metadata: Metadata = { title: "Food cost" };

function Pct({ m }: { m: SerializedMetric }) {
  if (m.value === null) return <span title={m.warnings.join(" ")}>—</span>;
  return <>{m.value}%</>;
}

export default async function FoodCost({ params }: PageProps<"/l/[locationId]/reports/food-cost">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "reports:read");
  const periods = await foodCostPeriods(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/reports`}>← Reports</Link></p>
      <h1>Food cost</h1>
      <p className="small muted">
        <b>Actual</b> = beginning count + purchases − ending count, divided by food sales. It needs two complete full counts, every invoice posted, and sales for every day.
        <b> Theoretical</b> = what recipes say you used, from item sales. The gap between them is waste, over-portioning, theft or data errors.
      </p>
      {periods.length === 0 ? (
        <div className="card stack">
          <p>Food cost appears after two approved full counts.</p>
          <Link className="btn" href={`/l/${locationId}/inventory/counts`} style={{ justifySelf: "start" }}>Go to counts</Link>
        </div>
      ) : (
        periods.map((p) => (
          <section key={`${p.beginCount.id}-${p.endCount.id}`} className="card stack">
            <div className="spread">
              <h2 style={{ margin: 0 }}>{shortDate(p.start)} – {shortDate(p.end)}</h2>
              {p.actualPercent.status === "ok" ? <span className="pill ok">Actual</span> : <span className="pill warn">Actual not available</span>}
            </div>
            <div className="cards">
              <div className="card stat"><div className="label">Actual food cost</div><div className="value"><Pct m={p.actualPercent} /></div><div className="note">{usd(p.cogs.value)} cost of goods</div></div>
              <div className="card stat">
                <div className="label">Theoretical food cost</div>
                <div className={`value ${p.theoretical.percent ? "" : "na"}`}>{p.theoretical.percent ? `${p.theoretical.percent}%` : "—"}{p.theoretical.status === "partial" && <span className="pill warn" style={{ marginLeft: 8, verticalAlign: "middle" }}>Partial</span>}</div>
                <div className="note">{p.theoretical.coveragePercent ? `${p.theoretical.coveragePercent}% of items sold have recipes` : "Needs item sales and recipes"}</div>
              </div>
              <div className="card stat"><div className="label">Gap</div><div className="value">{p.variancePoints ? `${p.variancePoints} pts` : "—"}</div><div className="note">actual − theoretical</div></div>
              <div className="card stat"><div className="label">Purchasing ratio</div><div className="value"><Pct m={p.purchasingPercent} /></div><div className="note">purchases ÷ sales, not food cost</div></div>
            </div>
            <div className="tablewrap">
              <table>
                <tbody>
                  <tr><td>Beginning inventory ({shortDate(p.beginCount.businessDate)}){!p.beginCount.complete && <span className="pill bad" style={{ marginLeft: 6 }}>Incomplete count</span>}</td><td className="num">{usd(p.beginCount.value)}</td></tr>
                  <tr><td>+ Food purchases{p.pendingInvoices > 0 && <span className="pill warn" style={{ marginLeft: 6 }}>{p.pendingInvoices} invoice{p.pendingInvoices === 1 ? "" : "s"} not posted</span>}</td><td className="num">{usd(p.netPurchases)}</td></tr>
                  <tr><td>− Ending inventory ({shortDate(p.endCount.businessDate)}){!p.endCount.complete && <span className="pill bad" style={{ marginLeft: 6 }}>Incomplete count</span>}</td><td className="num">{usd(p.endCount.value)}</td></tr>
                  <tr><td><b>= Cost of goods</b></td><td className="num"><b>{usd(p.cogs.value)}</b></td></tr>
                  <tr><td>Food sales</td><td className="num">{usd(p.netSales)}</td></tr>
                  <tr><td>Theoretical cost from recipes</td><td className="num">{usd(p.theoretical.cogs)}</td></tr>
                </tbody>
              </table>
            </div>
            {[...p.cogs.warnings, ...p.actualPercent.warnings].length > 0 && <p className="notice warn">{[...new Set([...p.cogs.warnings, ...p.actualPercent.warnings])].join(" ")}</p>}
            {p.missingSalesDates.length > 0 && <p className="notice warn">No sales report for {p.missingSalesDates.map(shortDate).join(", ")}.</p>}
            {p.misalignedWeeklyReports > 0 && <p className="notice warn">A weekly or multi-day sales report does not line up with these count dates. Those totals are never split into days, so count on the last day of the sales period.</p>}
            {(p.theoretical.unmappedNames.length > 0 || p.theoretical.noRecipeItems.length > 0 || p.theoretical.missingCostIngredients.length > 0 || p.theoretical.warnings.length > 0 || p.theoretical.missingItemSalesDates.length > 0) && (
              <details>
                <summary>What is missing from theoretical cost</summary>
                <ul className="small">
                  {p.theoretical.unmappedNames.length > 0 && <li>POS names not linked: {p.theoretical.unmappedNames.join(", ")} (<Link href={`/l/${locationId}/sales/items`}>link them</Link>)</li>}
                  {p.theoretical.noRecipeItems.length > 0 && <li>Menu items without a working recipe: {p.theoretical.noRecipeItems.join(", ")} (<Link href={`/l/${locationId}/recipes`}>recipes</Link>)</li>}
                  {p.theoretical.missingCostIngredients.length > 0 && <li>Ingredients with no cost yet: {p.theoretical.missingCostIngredients.join(", ")}</li>}
                  {p.theoretical.missingItemSalesDates.length > 0 && <li>No item sales for {p.theoretical.missingItemSalesDates.map(shortDate).join(", ")}</li>}
                  {p.theoretical.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              </details>
            )}
          </section>
        ))
      )}
    </div>
  );
}
