import type { Metadata } from "next";
import Link from "next/link";
import { Uploader } from "@/components/Uploader";
import { StatusPill, shortDate } from "@/lib/format";
import { can } from "@/server/access";
import { listItemSalesImports } from "@/server/services/itemSales";
import { requireLocationCtx } from "@/server/session";

export const metadata: Metadata = { title: "Item sales" };

export default async function ItemSales({ params }: PageProps<"/l/[locationId]/sales/items">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const imports = await listItemSalesImports(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/sales`}>← Sales</Link></p>
      <h1>Item sales (product mix)</h1>
      <p className="small muted">
        How many of each menu item sold, by day. Used with recipes to estimate theoretical food cost. Dollar sales for ratios still come from your sales summaries.
      </p>
      {can(ctx.role, "sales:import") && (
        <>
          <Uploader endpoint={`/api/locations/${locationId}/item-sales`} accept=".csv,.xlsx" label="Upload an item sales export" next={{ key: "import", prefix: `/l/${locationId}/sales/items` }} />
          <p className="small muted">Use the <a href={`/api/locations/${locationId}/item-sales/template`}>item sales template (CSV)</a>: business_date, item, quantity, net_sales, prepared_voids. Prepared voids are items made and then voided; they still used ingredients.</p>
        </>
      )}
      <h2>Imports</h2>
      {imports.length === 0 ? <div className="card muted">No item sales yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Dates</th><th>Status</th></tr></thead>
            <tbody>
              {imports.map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/l/${locationId}/sales/items/${i.id}`}>{shortDate(i.startDate)}{i.endDate !== i.startDate ? ` – ${shortDate(i.endDate)}` : ""}</Link></td>
                  <td><StatusPill status={i.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
