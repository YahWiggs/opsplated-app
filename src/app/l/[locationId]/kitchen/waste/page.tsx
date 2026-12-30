import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { locationToday, wasteBetween, wasteItemSuggestions } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { D, sum } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { deleteWasteAction, logWasteAction } from "../actions";
import { ActionButton } from "../ui";
import { REASON_LABEL } from "../labels";
import { WasteForm } from "./WasteForm";

export const metadata: Metadata = { title: "Waste" };

export default async function Waste({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/waste">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:waste", "ops:manage"]);
  const { today, weekStart } = await locationToday(db, ctx);
  const range = sp.range === "30" ? "30" : sp.range === "ytd" ? "ytd" : "week";
  const from = range === "week" ? weekStart : range === "30" ? addDays(today, -29) : `${today.slice(0, 4)}-01-01`;
  const [entries, suggestions] = await Promise.all([wasteBetween(db, ctx, from, today), wasteItemSuggestions(db, ctx)]);
  const manage = can(ctx, "ops:manage");
  const logger = can(ctx, "kitchen:waste");
  const costed = entries.filter((e) => e.estimatedCost !== null);
  const total = sum(costed.map((e) => D(e.estimatedCost!)));

  const byReason = Object.keys(REASON_LABEL)
    .map((r) => {
      const list = entries.filter((e) => e.reason === r);
      return { reason: r, count: list.length, cost: sum(list.map((e) => D(e.estimatedCost ?? 0))) };
    })
    .filter((r) => r.count > 0)
    .sort((a, b) => b.cost.cmp(a.cost) || b.count - a.count);

  const itemMap = new Map<string, { item: string; count: number; cost: ReturnType<typeof D> }>();
  for (const e of entries) {
    const k = e.item.toLowerCase();
    const cur = itemMap.get(k) ?? { item: e.item, count: 0, cost: D(0) };
    cur.count += 1;
    cur.cost = cur.cost.plus(e.estimatedCost ?? 0);
    itemMap.set(k, cur);
  }
  const topItems = [...itemMap.values()].sort((a, b) => b.cost.cmp(a.cost) || b.count - a.count).slice(0, 5);
  const base = `/l/${locationId}/kitchen`;
  const tab = (r: string, label: string) => (
    <Link key={r} href={`?range=${r}`} className={`btn small ${range === r ? "" : "secondary"}`}>{label}</Link>
  );

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Waste</h1>
      {logger && (
        <>
          <h2>Log waste</h2>
          <WasteForm action={logWasteAction.bind(null, locationId)} today={today} suggestions={suggestions} />
        </>
      )}

      <div className="spread">
        <h2>Summary</h2>
        <div className="row">{tab("week", "This week")}{tab("30", "Last 30 days")}{tab("ytd", "Year to date")}</div>
      </div>
      <div className="cards">
        <div className="card stat"><div className="label">Waste cost</div><div className="value">{usd(total.toFixed(2))}</div><div className="note">{costed.length < entries.length ? `${entries.length - costed.length} entries have no cost` : `from ${shortDate(from)}`}</div></div>
        <div className="card stat"><div className="label">Entries</div><div className="value">{entries.length}</div></div>
        <div className="card stat"><div className="label">Top reason</div><div className="value" style={{ fontSize: 28 }}>{byReason[0] ? REASON_LABEL[byReason[0].reason] : "—"}</div></div>
      </div>
      {entries.length > 0 && (
        <div className="grid2" style={{ alignItems: "start" }}>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Reason</th><th className="num">Entries</th><th className="num">Cost</th></tr></thead>
              <tbody>{byReason.map((r) => <tr key={r.reason}><td>{REASON_LABEL[r.reason]}</td><td className="num">{r.count}</td><td className="num">{usd(r.cost.toFixed(2))}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Most wasted</th><th className="num">Entries</th><th className="num">Cost</th></tr></thead>
              <tbody>{topItems.map((r) => <tr key={r.item}><td>{r.item}</td><td className="num">{r.count}</td><td className="num">{usd(r.cost.toFixed(2))}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}

      <h2>Entries</h2>
      {entries.length === 0 ? <div className="card muted">Nothing logged for this period.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Date</th><th>Item</th><th className="num">Qty</th><th>Reason</th><th className="num">Cost</th><th>Notes</th>{manage && <th></th>}</tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{shortDate(e.businessDate)}</td>
                  <td>{e.item}</td>
                  <td className="num">{Number(e.quantity)} {e.unit}</td>
                  <td>{REASON_LABEL[e.reason]}</td>
                  <td className="num">{usd(e.estimatedCost)}</td>
                  <td className="small">{e.notes ?? ""}</td>
                  {manage && <td><ActionButton run={deleteWasteAction.bind(null, locationId, e.id)} label="Delete" confirm="Delete?" /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
