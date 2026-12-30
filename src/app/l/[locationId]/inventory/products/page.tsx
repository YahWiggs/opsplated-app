import type { Metadata } from "next";
import Link from "next/link";
import { shortDate, usd } from "@/lib/format";
import { listIngredients, listVendorProducts } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";
import { mapProductAction } from "../actions";
import { MapProductForm } from "./MapProductForm";

export const metadata: Metadata = { title: "Link invoice products" };

export default async function Products({ params, searchParams }: PageProps<"/l/[locationId]/inventory/products">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const showAll = sp.all === "1";
  const { ctx, db } = await requireLocationCtx(locationId, "inventory:manage");
  const [products, ings] = await Promise.all([listVendorProducts(db, ctx, { unmappedOnly: !showAll }), listIngredients(db, ctx)]);
  const base = `/l/${locationId}/inventory/products`;
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/inventory`}>← Inventory</Link></p>
      <h1>Link invoice products</h1>
      <p className="small muted">
        Link each vendor item to an ingredient and say how much is in one case. Approved invoices then add to stock automatically, including past deliveries.
        Weight and volume are never converted into each other unless the ingredient has a density.
      </p>
      <div className="row">
        <Link className={showAll ? "btn secondary small" : "btn small"} href={base}>Not linked yet</Link>
        <Link className={showAll ? "btn small" : "btn secondary small"} href={`${base}?all=1`}>All products</Link>
      </div>
      {ings.length === 0 && <p className="notice warn">Add ingredients first. <Link href={`/l/${locationId}/inventory/ingredients`}>Ingredients</Link></p>}
      {products.length === 0 ? (
        <div className="card muted">{showAll ? "No invoice products yet. They appear here after an invoice is approved." : "Every food and beverage product is linked."}</div>
      ) : (
        products.map((p) => (
          <div key={p.id} className="card stack" style={{ gap: 8 }}>
            <div className="spread">
              <div>
                <b>{p.description ?? p.sku}</b>
                <div className="small muted">{p.vendorName} · item {p.sku} · {p.category}{p.lastPackSize ? ` · pack ${p.lastPackSize}` : ""}</div>
              </div>
              <div className="small muted" style={{ textAlign: "right" }}>
                Last price {usd(p.lastPrice)}{p.purchaseUnit ? ` / ${p.purchaseUnit}` : ""}<br />{p.lastDate ? shortDate(p.lastDate) : ""}
              </div>
            </div>
            <MapProductForm
              action={mapProductAction.bind(null, locationId, p.id)}
              ingredients={ings.map((i) => ({ id: i.id, name: i.name, baseUnit: i.baseUnit }))}
              current={{ ingredientId: p.ingredientId, catchWeight: p.catchWeight, packQuantity: p.packQuantity, packUnit: p.packUnit }}
              suggestedPack={p.lastPackSize}
            />
          </div>
        ))
      )}
    </div>
  );
}
