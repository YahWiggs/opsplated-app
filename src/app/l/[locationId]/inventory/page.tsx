import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { D } from "@/domain/money";
import { shortDate, usd } from "@/lib/format";
import { showQty, showUnitCost } from "@/lib/units";
import { can } from "@/server/access";
import { caseLabel, packWords } from "@/domain/inventory/casePack";
import { casePacks } from "@/server/services/counts";
import { listIngredients, listVendorProducts, stockState, unitsOf } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";

export const metadata: Metadata = { title: "Inventory" };

export default async function Inventory({ params }: PageProps<"/l/[locationId]/inventory">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:count", "inventory:approve", "inventory:manage"]);
  const base = `/l/${locationId}/inventory`;
  const [ings, state, unmapped, packs] = await Promise.all([listIngredients(db, ctx), stockState(db, ctx), listVendorProducts(db, ctx, { unmappedOnly: true }), casePacks(db, ctx)]);
  const manage = can(ctx, "inventory:manage");
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const countedOn = (iso: string) => shortDate(businessDate(new Date(iso), loc.timezone, loc.businessDayCutoff));
  const areas = new Map<string, typeof ings>();
  for (const i of ings) {
    const k = i.storageArea || "No storage area";
    areas.set(k, [...(areas.get(k) ?? []), i]);
  }
  return (
    <div className="stack">
      <div className="spread">
        <h1>Inventory</h1>
        <div className="row">
          <Link className="btn" href={`${base}/counts`}>Counts</Link>
          {manage && <Link className="btn secondary" href={`${base}/ingredients`}>Ingredients</Link>}
        </div>
      </div>
      {manage && unmapped.length > 0 && (
        <p className="notice warn">
          {unmapped.length} food or beverage product{unmapped.length === 1 ? "" : "s"} from your invoices {unmapped.length === 1 ? "is" : "are"} not linked to an ingredient, so {unmapped.length === 1 ? "it does" : "they do"} not add to stock.{" "}
          <Link href={`${base}/products`}>Link products</Link>
        </p>
      )}
      <p className="small muted">
        On hand = last approved count + deliveries since, at average cost. Sales usage is not subtracted yet, so this is not a live estimate between counts.
      </p>
      {ings.length === 0 ? (
        <div className="card stack">
          <p>No ingredients yet.</p>
          {manage && <Link className="btn" href={`${base}/ingredients`} style={{ justifySelf: "start" }}>Add ingredients</Link>}
        </div>
      ) : (
        [...areas.entries()].map(([area, list]) => (
          <section key={area} className="stack">
            <h2>{area}</h2>
            <div className="tablewrap">
              <table>
                <thead><tr><th>Item</th><th className="num">Counted + received</th><th className="num">Avg cost</th><th className="num">Value</th><th>Last counted</th></tr></thead>
                <tbody>
                  {list.map((i) => {
                    const s = state.get(i.id);
                    const units = { ...unitsOf(i), displayUnit: i.displayUnit };
                    const value = s?.unitCost ? s.quantity.times(s.unitCost).toFixed(2) : null;
                    const pack = packs.get(i.id) ?? null;
                    const caseText = pack ? `${caseLabel(pack) ?? "1 case"} = ${showQty(pack.caseBase, units, 1)}` : null;
                    const onShelf = s && pack ? packWords(s.quantity.toString(), pack) : null;
                    return (
                      <tr key={i.id}>
                        <td>
                          {manage ? <Link href={`${base}/ingredients/${i.id}`}>{i.name}</Link> : i.name}
                          {caseText && <div className="small muted" style={{ opacity: 0.75 }}>{caseText}</div>}
                        </td>
                        <td className="num">
                          {s ? showQty(s.quantity.toString(), units) : "—"}
                          {onShelf && <div className="small muted" style={{ opacity: 0.75 }}>≈ {onShelf}</div>}{s && s.quantity.isNeg() && <span className="pill bad" style={{ marginLeft: 6 }}>Negative</span>}
                        </td>
                        <td className="num">{showUnitCost(s?.unitCost?.toString(), units)}</td>
                        <td className="num">{usd(value)}</td>
                        <td>{s?.lastCountAt ? countedOn(s.lastCountAt) : <span className="pill warn">Never</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
      <p className="small muted">Total at average cost: {usd([...state.values()].reduce((t, s) => (s.unitCost ? t.plus(s.quantity.times(s.unitCost)) : t), D(0)).toFixed(2))}</p>
    </div>
  );
}
