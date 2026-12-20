import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { and, eq, isNull } from "drizzle-orm";
import { vendors as vendorsTable } from "@/db/schema";
import { can } from "@/server/access";
import { listOrderItems, orderSheet } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { addDays } from "@/domain/sales/sales";
import { saveOrderItemAction, saveOrderSheetAction } from "../extraActions";
import { Editable, PrintButton } from "../ui";
import { OrderItemForm, OrderSheetForm } from "./OrderForms";

export const metadata: Metadata = { title: "Order guide" };

export default async function Orders({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/orders">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:orders", "ops:manage"]);
  const { today } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;
  const manage = can(ctx, "ops:manage");
  const logger = can(ctx, "kitchen:orders");
  const [sheet, allItems, vendorRows] = await Promise.all([
    orderSheet(db, ctx, date),
    manage ? listOrderItems(db, ctx, true) : Promise.resolve([]),
    db.select({ name: vendorsTable.name }).from(vendorsTable).where(and(eq(vendorsTable.organizationId, ctx.organizationId), isNull(vendorsTable.deletedAt))),
  ]);
  const vendorNames = [...new Set([...vendorRows.map((v) => v.name), ...allItems.flatMap((i) => (i.vendor ? [i.vendor] : []))])].sort();
  const base = `/l/${locationId}/kitchen`;
  const toOrder = sheet.filter((s) => (s.orderQty ?? s.suggested) && Number(s.orderQty ?? s.suggested) > 0);
  const row = (s: (typeof sheet)[number]) => ({ id: s.item.id, name: s.item.name, vendor: s.item.vendor, unit: s.item.unit, storageArea: s.item.storageArea, par: s.par, onHand: s.onHand, orderQty: s.orderQty });

  if (sp.print === "1") {
    const vendors = [...new Set(toOrder.map((s) => s.item.vendor ?? ""))];
    return (
      <div className="stack">
        <div className="spread no-print">
          <Link className="small" href={`?date=${date}`}>← Back to the order guide</Link>
          <PrintButton label="Print order" />
        </div>
        <h1>Order: {shortDate(date)}</h1>
        {toOrder.length === 0 ? <p>Nothing to order. Count on hand first.</p> : (
          <table className="print-table">
            <thead><tr><th>Item</th><th className="num">On hand</th><th className="num">Par</th><th className="num">Order</th></tr></thead>
            <tbody>
              {vendors.map((v) => (
                <Fragment key={v}>
                  <tr><th colSpan={4}>{v || "No vendor"}</th></tr>
                  {toOrder.filter((s) => (s.item.vendor ?? "") === v).map((s) => (
                    <tr key={s.item.id}>
                      <td>{s.item.name}</td>
                      <td className="num">{s.onHand !== null ? Number(s.onHand) : ""}</td>
                      <td className="num">{Number(s.par)}</td>
                      <td className="num"><strong>{Number(s.orderQty ?? s.suggested)} {s.item.unit}</strong></td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
  }

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Order guide</h1>
          <p className="muted">{shortDate(date)} · {sheet.length} items · {toOrder.length} to order</p>
        </div>
        <div className="row">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>← Day before</Link>
          {date !== today && <Link className="btn small secondary" href="?">Today</Link>}
          {sheet.length > 0 && <Link className="btn small secondary" href={`?date=${date}&print=1`}>Printable order</Link>}
        </div>
      </div>

      {sheet.length === 0 ? (
        <div className="notice info">{manage ? "Add what you order below, with a par for each. Then count what's on hand on order day and the guide works out what to order." : "A manager needs to add order guide items first."}</div>
      ) : logger ? (
        <OrderSheetForm key={date} action={saveOrderSheetAction.bind(null, locationId, date)} rows={sheet.map(row)} />
      ) : null}

      {manage && (
        <>
          <h2>Items and pars</h2>
          <OrderItemForm action={saveOrderItemAction.bind(null, locationId, null)} vendors={vendorNames} />
          {allItems.length > 0 && (
            <div className="card stack">
              {allItems.map((i) => (
                <Editable
                  key={i.id}
                  summary={<span>{i.name} <span className="small muted">· {i.vendor ?? "no vendor"} · par {Number(i.par)} {i.unit}</span> {!i.active && <span className="pill">Inactive</span>}</span>}
                >
                  <OrderItemForm
                    action={saveOrderItemAction.bind(null, locationId, i.id)}
                    vendors={vendorNames}
                    initial={{ id: i.id, name: i.name, vendor: i.vendor, unit: i.unit, storageArea: i.storageArea, par: i.par, onHand: null, orderQty: null, active: i.active }}
                  />
                </Editable>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
