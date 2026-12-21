import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { can } from "@/server/access";
import { getKitchenSettings, listPrepItems, locationToday, prepChart, prepSourceOptions } from "@/server/services/ops";
import type { PrepEstimate } from "@/domain/inventory/prepEstimate";
import { salesForecast } from "@/server/services/kitchen";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { prepNeeded } from "@/domain/ops";
import { addDays } from "@/domain/sales/sales";
import { savePrepChartAction, savePrepItemAction, savePrepSettingsAction } from "../actions";
import { Editable, PrintButton } from "../ui";
import { PrepChartForm, PrepItemForm, PrepSettingsForm } from "./PrepForms";

export const metadata: Metadata = { title: "Prep chart" };

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function clock(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

const fmt = (d: { toFixed: (n: number) => string }) => String(Number(d.toFixed(1)));

/** One line on how an item's amount was worked out. */
function basisText(e: PrepEstimate | null, date: string, unit: string, cushionPct: number, countAt: string): string | null {
  if (!e) return null;
  if (e.error) return `Estimate off: ${e.error}`;
  const today = DAY[new Date(`${date}T12:00:00Z`).getUTCDay()];
  const tomorrow = DAY[(new Date(`${date}T12:00:00Z`).getUTCDay() + 1) % 7];
  if (!e.need) {
    const missing = countAt !== "close" && !e.today.days ? today : tomorrow;
    return `No item sales for the last 6 ${missing}s yet, so the fixed par is used.`;
  }
  const parts = [];
  if (countAt !== "close" && e.today.average) parts.push(`${fmt(e.today.average)} ${unit} on ${today}s (${e.today.days})`);
  if (e.tomorrow.average) parts.push(`${fmt(e.tomorrow.average)} on ${tomorrow}s (${e.tomorrow.days})`);
  return `Avg use ${parts.join(", ")}${cushionPct ? ` · +${cushionPct}%` : ""}`;
}

export default async function Prep({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/prep">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:prep", "ops:manage"]);
  const { today } = await locationToday(db, ctx);
  const tomorrow = addDays(today, 1);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= tomorrow ? sp.date : today;
  const manage = can(ctx, "ops:manage");
  const [chart, allItems, [forecast], settings, options] = await Promise.all([
    prepChart(db, ctx, date),
    manage ? listPrepItems(db, ctx, true) : Promise.resolve([]),
    salesForecast(db, ctx, date, 1),
    getKitchenSettings(db, ctx),
    manage ? prepSourceOptions(db, ctx) : Promise.resolve({ ingredients: [], recipes: [], menuItems: [] }),
  ]);
  const { prep } = settings;
  const coverLabel = clock(prep.coverUntil);
  const sourceName = new Map([...options.ingredients, ...options.recipes, ...options.menuItems].map((o) => [o.value, o.label]));
  const printView = sp.print === "1";
  const stations = [...new Set(allItems.flatMap((i) => (i.station ? [i.station] : [])))].sort();
  const doneCount = chart.filter((c) => c.done).length;
  const base = `/l/${locationId}/kitchen`;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();

  const forecastNote = forecast?.forecast ? ` · forecast sales ${usd(forecast.forecast.toFixed(2), 0)}` : "";

  if (printView) {
    return (
      <div className="stack">
        <div className="spread no-print">
          <Link className="small" href={`?date=${date}`}>← Back to the prep chart</Link>
          <PrintButton label="Print cook chart" />
        </div>
        <h1>Prep / cook chart</h1>
        <p>{DAY[dow]} {shortDate(date)}{forecastNote} · prep to last until {coverLabel} {DAY[(dow + 1) % 7]}</p>
        <table className="print-table">
          <thead><tr><th>Item</th><th className="num">Need</th><th className="num">On hand</th><th className="num">To prep</th><th>Use by</th><th>Done</th><th>Initials</th></tr></thead>
          <tbody>
            {chart.map((c, i) => (
              <Fragment key={c.item.id}>
                {c.item.station !== chart[i - 1]?.item.station && <tr><th colSpan={7}>{c.item.station ?? "Other"}</th></tr>}
                <tr>
                  <td>{c.item.name}</td>
                  <td className="num">{Number(Number(c.par).toFixed(2))} {c.item.unit}</td>
                  <td className="num">{c.onHand !== null ? Number(c.onHand) : ""}</td>
                  <td className="num"><strong>{c.onHand !== null ? Number(prepNeeded(c.par, c.onHand).toFixed(2)) : ""}</strong></td>
                  <td>{c.item.shelfLifeDays !== null ? shortDate(addDays(date, c.item.shelfLifeDays)) : ""}</td>
                  <td>{c.done ? "✓" : "☐"}</td>
                  <td>{c.initials ?? ""}</td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Prep chart</h1>
          <p className="muted">{DAY[dow]} {shortDate(date)} · {doneCount} of {chart.length} done{forecastNote}</p>
        </div>
        <div className="row">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>← Day before</Link>
          {date !== today && <Link className="btn small secondary" href="?">Today</Link>}
          {date < tomorrow && <Link className="btn small secondary" href={`?date=${addDays(date, 1)}`}>Next day →</Link>}
          {chart.length > 0 && <Link className="btn small secondary" href={`?date=${date}&print=1`}>Printable cook chart</Link>}
        </div>
      </div>

      {chart.length === 0 ? (
        <div className="notice info">{manage ? "Add the items you prep below, with a par for each day. The chart works out how much to prep from what's on hand." : "A manager needs to add prep items first."}</div>
      ) : (
        <PrepChartForm
          key={date}
          action={savePrepChartAction.bind(null, locationId, date)}
          readOnly={!can(ctx, "kitchen:prep")}
          rows={chart.map((c) => ({
            id: c.item.id,
            name: c.item.name,
            unit: c.item.unit,
            station: c.item.station,
            shelfLifeDays: c.item.shelfLifeDays,
            par: c.par,
            parSource: c.parSource,
            basis: basisText(c.estimate, date, c.item.unit, prep.cushionPct, prep.countAt),
            onHand: c.onHand,
            prepped: c.prepped,
            done: c.done,
            initials: c.initials,
          }))}
        />
      )}
      <p className="small muted">
        Count what you have on hand, and To prep shows how much more to make so it lasts until {coverLabel} {DAY[(dow + 1) % 7]}. Need is estimated from the item sales (product mix) of the last 6 {DAY[dow]}s and {DAY[(dow + 1) % 7]}s and the recipes, plus a {prep.cushionPct}% cushion. Items not linked to sales, or without sales history yet, use their fixed par. Leave on hand blank to prep the full amount.
      </p>

      {manage && (
        <>
          <h2>Prep items and pars</h2>
          <PrepItemForm action={savePrepItemAction.bind(null, locationId, null)} stations={stations} options={options} />
          {allItems.length > 0 && (
            <div className="card stack">
              {allItems.map((i) => (
                <Editable
                  key={i.id}
                  summary={
                    <span>
                      {i.name}{" "}
                      <span className="small muted">
                        · {i.station ?? "no station"} · {linkLabel(i, sourceName) ?? `par ${i.pars.map((p) => Number(p)).join("/")} ${i.unit}`}
                      </span>{" "}
                      {!i.active && <span className="pill">Inactive</span>}
                    </span>
                  }
                >
                  <PrepItemForm action={savePrepItemAction.bind(null, locationId, i.id)} initial={i} stations={stations} options={options} />
                </Editable>
              ))}
            </div>
          )}
          <h2>Estimate settings</h2>
          <PrepSettingsForm action={savePrepSettingsAction.bind(null, locationId)} initial={prep} />
        </>
      )}
    </div>
  );
}

function linkLabel(i: { ingredientId: string | null; recipeId: string | null; menuItemId: string | null }, names: Map<string, string>): string | null {
  const key = i.ingredientId ? `i:${i.ingredientId}` : i.recipeId ? `r:${i.recipeId}` : i.menuItemId ? `m:${i.menuItemId}` : null;
  return key ? `estimated from ${names.get(key) ?? "a linked item"}` : null;
}
