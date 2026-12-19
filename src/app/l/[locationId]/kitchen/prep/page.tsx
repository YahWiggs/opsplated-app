import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { listPrepItems, locationToday, prepChart } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { addDays } from "@/domain/sales/sales";
import { savePrepChartAction, savePrepItemAction } from "../actions";
import { Editable } from "../ui";
import { PrepChartForm, PrepItemForm } from "./PrepForms";

export const metadata: Metadata = { title: "Prep chart" };

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default async function Prep({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/prep">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { today } = await locationToday(db, ctx);
  const tomorrow = addDays(today, 1);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= tomorrow ? sp.date : today;
  const manage = can(ctx.role, "ops:manage");
  const [chart, allItems] = await Promise.all([prepChart(db, ctx, date), manage ? listPrepItems(db, ctx, true) : Promise.resolve([])]);
  const stations = [...new Set(allItems.flatMap((i) => (i.station ? [i.station] : [])))].sort();
  const doneCount = chart.filter((c) => c.done).length;
  const base = `/l/${locationId}/kitchen`;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Prep chart</h1>
          <p className="muted">{DAY[dow]} {shortDate(date)} · {doneCount} of {chart.length} done</p>
        </div>
        <div className="row">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>← Day before</Link>
          {date !== today && <Link className="btn small secondary" href="?">Today</Link>}
          {date < tomorrow && <Link className="btn small secondary" href={`?date=${addDays(date, 1)}`}>Next day →</Link>}
        </div>
      </div>

      {chart.length === 0 ? (
        <div className="notice info">{manage ? "Add the items you prep below, with a par for each day. The chart works out how much to prep from what's on hand." : "A manager needs to add prep items first."}</div>
      ) : (
        <PrepChartForm
          key={date}
          action={savePrepChartAction.bind(null, locationId, date)}
          readOnly={!can(ctx.role, "ops:log")}
          rows={chart.map((c) => ({ id: c.item.id, name: c.item.name, unit: c.item.unit, station: c.item.station, shelfLifeDays: c.item.shelfLifeDays, par: c.par, onHand: c.onHand, prepped: c.prepped, done: c.done, initials: c.initials }))}
        />
      )}
      <p className="small muted">To prep = par for the day minus on hand. Leave on hand blank to prep the full par.</p>

      {manage && (
        <>
          <h2>Prep items and pars</h2>
          <PrepItemForm action={savePrepItemAction.bind(null, locationId, null)} stations={stations} />
          {allItems.length > 0 && (
            <div className="card stack">
              {allItems.map((i) => (
                <Editable
                  key={i.id}
                  summary={<span>{i.name} <span className="small muted">· {i.station ?? "no station"} · par {i.pars.map((p) => Number(p)).join("/")} {i.unit}</span> {!i.active && <span className="pill">Inactive</span>}</span>}
                >
                  <PrepItemForm action={savePrepItemAction.bind(null, locationId, i.id)} initial={i} stations={stations} />
                </Editable>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
