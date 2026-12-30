import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { can } from "@/server/access";
import { getKitchenSettings, locationToday } from "@/server/services/ops";
import { getPrepSheet, prepExtraNotes, prepRuleNotes } from "@/server/services/prepSheets";
import { closedReason } from "@/domain/closures";
import { dayOfWeek } from "@/domain/calendar";
import { bakerOffFor, prepDaysFor } from "@/server/services/closures";
import { salesForecast } from "@/server/services/kitchen";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { addDays } from "@/domain/sales/sales";
import { addPrepItemsAction, createPrepSheetAction, prepExtrasAction, removePrepItemAction, savePrepCountsAction, savePrepMadeAction, savePrepSettingsAction, setPrepBakerOffAction } from "../actions";
import { ActionForm, PrintButton } from "../ui";
import { AddItems, BakerOffSwitch, CountForm, PrepSettingsForm, ResultsForm, SheetLine } from "./PrepForms";

export const metadata: Metadata = { title: "Prep sheet" };

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function clock(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

const one = (v: string | null) => (v === null ? null : String(Number(Number(v).toFixed(1))));

export default async function Prep({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/prep">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:prep", "ops:manage"]);
  const { loc, today } = await locationToday(db, ctx);
  const tomorrow = addDays(today, 1);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= tomorrow ? sp.date : today;
  const editing = sp.edit === "1";
  const printView = sp.print === "1";
  const manage = can(ctx, "ops:manage");
  const canPrep = can(ctx, "kitchen:prep");
  const [found, settings, [forecast], notes, extras] = await Promise.all([getPrepSheet(db, ctx, date), getKitchenSettings(db, ctx), salesForecast(db, ctx, date, 1), prepRuleNotes(db, ctx), prepExtraNotes(db, ctx, date)]);
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const day = DAY[dow];
  // A sheet keeps the days it was worked out for; sheets from before closed days existed cover the next day.
  const days = found ? (found.sheet.settings.days ?? { open: true, next: addDays(date, 1) }) : await prepDaysFor(db, ctx, date);
  const nextDay = DAY[dayOfWeek(days.next ?? addDays(date, 1))];
  const base = `/l/${locationId}/kitchen`;
  const prepSettings = found?.sheet.settings ?? settings.prep;
  const coverLabel = days.next ? `${clock(prepSettings.coverUntil)} ${nextDay}` : "you close";
  // For bread only: the baker is off the next day, so it lasts until they're back.
  const bakerOff = found?.sheet.settings.bakerOff ?? null;
  const offDays = bakerOff ?? (await bakerOffFor(db, ctx, date));
  const offDay = DAY[dayOfWeek(addDays(date, 1))];
  const breadUntil = offDays.back ? `${clock(prepSettings.coverUntil)} ${DAY[dayOfWeek(offDays.back)]}` : `you close ${offDay}`;
  const breadNote = bakerOff?.off ? `lasts until ${breadUntil} (baker off ${offDay})` : null;
  const bakerLabel = `Baker is off ${offDay}`;
  const bakerDetail = !offDays.off ? `You're closed ${offDay}, so bread doesn't need extra.` : bakerOff ? `Bread covers all of ${offDay} and lasts until ${breadUntil}. Everything else stays the same.` : `Turn on to make enough bread to last until ${breadUntil}. Everything else stays the same.`;
  const closedText = days.open ? null : `Closed today${closedReason(loc, date) ? ` (${closedReason(loc, date)})` : ""}, so no prep is needed. If you're opening, set a sales estimate for ${day} on the schedule${found ? ", then press Refresh estimates" : ""}.`;

  const lines: SheetLine[] = (found?.lines ?? []).map((l) => {
    const t = one(l.todayAvg);
    const m = one(l.tomorrowAvg);
    const parts = [days.open && prepSettings.countAt !== "close" && t && t !== "0" ? `${t} on ${day}s` : null, m && m !== "0" ? `${m} on ${nextDay}s` : null].filter(Boolean);
    return {
      id: l.id,
      name: l.name,
      group: l.groupName,
      unit: l.unit,
      whole: l.whole,
      need: l.need,
      basis: [extras.get(l.nodeKey), notes.get(l.nodeKey), parts.length ? `Avg use ${parts.join(", ")}` : null].filter(Boolean).join(" · ") || null,
      onHand: l.onHand,
      toMake: l.toMake,
      made: l.made,
      added: l.added,
    };
  });
  const counted = lines.filter((l) => l.onHand !== null);
  const showResults = found?.sheet.status === "counted" && !editing;
  const uncountedAdds = lines.filter((l) => l.added && l.onHand === null);
  const everyday = settings.prep.everyday;
  const toMakeCount = counted.filter((l) => Number(l.toMake ?? 0) > 0).length;
  const history = found ? `Based on the last ${found.sheet.todayDays} ${day}s and ${found.sheet.tomorrowDays} ${nextDay}s of product mix` : null;
  const forecastNote = forecast?.forecast ? ` · forecast sales ${usd(forecast.forecast.toFixed(2), 0)}` : "";

  if (printView && found) {
    const rows = showResults ? counted : lines;
    return (
      <div className="stack">
        <div className="spread no-print">
          <Link className="small" href={`?date=${date}`}>← Back to the prep sheet</Link>
          <PrintButton label="Print" />
        </div>
        <h1>Prep sheet</h1>
        <p>{day} {shortDate(date)} · lasts until {coverLabel}{breadNote && <> · <strong>Bread {breadNote}</strong></>}</p>
        <table className="print-table">
          <thead><tr><th>Item</th><th className="num">Need</th><th className="num">On hand</th><th className="num">Make</th><th>Unit</th><th>Done</th></tr></thead>
          <tbody>
            {rows.map((l, i) => (
              <Fragment key={l.id}>
                {l.group !== rows[i - 1]?.group && <tr><th colSpan={6}>{l.group}{l.group === "Bread" && breadNote && ` · ${breadNote}`}</th></tr>}
                <tr>
                  <td>{l.name}</td>
                  <td className="num">{Number(Number(l.need).toFixed(2))}</td>
                  <td className="num">{l.onHand !== null ? Number(Number(l.onHand).toFixed(2)) : ""}</td>
                  <td className="num"><strong>{l.toMake !== null ? Number(Number(l.toMake).toFixed(2)) : ""}</strong></td>
                  <td>{l.unit}</td>
                  <td>{l.made ? "✓" : "☐"}</td>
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
          <h1>Prep sheet</h1>
          <p className="muted">{day} {shortDate(date)} · prep to last until {coverLabel}{forecastNote}</p>
        </div>
        <div className="row">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>← Day before</Link>
          {date !== today && <Link className="btn small secondary" href="?">Today</Link>}
          {date < tomorrow && <Link className="btn small secondary" href={`?date=${addDays(date, 1)}`}>Next day →</Link>}
          {found && <Link className="btn small secondary" href={`?date=${date}&print=1`}>Print</Link>}
          {manage && <Link className="btn small secondary" href={`${base}/prep/items`}>Everyday items</Link>}
          {manage && <Link className="btn small secondary" href={`${base}/prep/rules`}>Item rules</Link>}
          {canPrep && <Link className="btn small secondary" href={`${base}/prep/extras`}>Caterings &amp; extras</Link>}
        </div>
      </div>

      {manage && !everyday && (
        <div className="notice info">
          Pick your <Link href={`${base}/prep/items`}>everyday items</Link> once, and every new prep sheet starts with just those. Until then it lists everything.
        </div>
      )}

      {closedText && <div className="notice info">{closedText}</div>}

      {found && canPrep && date >= today && (offDays.off || bakerOff) && (
        <BakerOffSwitch key={`baker-${date}`} action={setPrepBakerOffAction.bind(null, locationId, date)} on={!!bakerOff} label={bakerLabel} detail={bakerDetail} />
      )}

      {!found ? (
        <div className="card stack">
          <p>
            Create the prep sheet for <strong>{day} {shortDate(date)}</strong>. It lists {everyday ? "your everyday items" : "every item"} with how much you need to last until {coverLabel}, from the product mix of the last 6 {day}s and {nextDay}s and the recipes.
          </p>
          {canPrep ? (
            date >= today ? (
              <ActionForm action={createPrepSheetAction.bind(null, locationId, date)} submitLabel="Create prep sheet" className="stack">
                {offDays.off && (
                  <label className="switch">
                    <input type="checkbox" role="switch" name="bakerOff" />
                    <span><strong>{bakerLabel}</strong><span className="small muted" style={{ display: "block" }}>{bakerDetail}</span></span>
                  </label>
                )}
                <span className="small muted">Then enter what you have on hand and press Continue. You can add more items for the day.</span>
              </ActionForm>
            ) : (
              <p className="small muted">No prep sheet was made for this day.</p>
            )
          ) : (
            <p className="small muted">You can see prep sheets once one is created.</p>
          )}
        </div>
      ) : showResults ? (
        <>
          <div className="notice info">
            {toMakeCount ? `${toMakeCount} item${toMakeCount === 1 ? "" : "s"} to make` : "You have enough of everything you counted"} · {counted.length} of {lines.length} items counted
            {found.sheet.initials ? ` by ${found.sheet.initials}` : ""}. Items left blank were skipped.
          </div>
          <div className="row">
            {canPrep && <Link className="btn small secondary" href={`?date=${date}&edit=1`}>Change counts</Link>}
          </div>
          {canPrep && uncountedAdds.length > 0 && (
            <div className="stack">
              <h2 style={{ margin: 0 }}>Added, not counted yet</h2>
              <CountForm action={savePrepCountsAction.bind(null, locationId, date)} remove={removePrepItemAction.bind(null, locationId, date)} lines={uncountedAdds} coverLabel={coverLabel} breadNote={breadNote} />
            </div>
          )}
          {counted.length ? <ResultsForm key={bakerOff ? "off" : "normal"} breadNote={breadNote} action={savePrepMadeAction.bind(null, locationId, date)} lines={counted} /> : <p className="muted">Nothing was counted.</p>}
        </>
      ) : canPrep ? (
        <>
          <p className="small muted">
            Need is how much you should have to last until {coverLabel}{breadNote && ` (bread until ${breadUntil})`}. Enter what you have on hand for the items you prep, then press Continue to see what to make. Leave the rest blank. {history}.
          </p>
          <CountForm key={`${date}-${found.sheet.status}`} action={savePrepCountsAction.bind(null, locationId, date)} remove={removePrepItemAction.bind(null, locationId, date)} lines={lines} coverLabel={coverLabel} breadNote={breadNote} />
        </>
      ) : (
        <p className="muted">The prep sheet hasn&apos;t been counted yet.</p>
      )}

      {found && canPrep && date >= today && <AddItems key={date} load={prepExtrasAction.bind(null, locationId, date)} add={addPrepItemsAction.bind(null, locationId, date)} />}

      {found && canPrep && date >= today && (
        <ActionForm action={createPrepSheetAction.bind(null, locationId, date)} submitLabel="Refresh estimates" className="row">
          <span className="small muted">Recalculates every need from the latest sales and settings. Counts and added items are kept.</span>
        </ActionForm>
      )}

      {manage && (
        <>
          <h2>Estimate settings</h2>
          <PrepSettingsForm action={savePrepSettingsAction.bind(null, locationId)} initial={settings.prep} />
          <p className="small muted"><Link href={`${base}/prep/items`}>Choose the everyday items on the prep sheet</Link>.</p>
          <p className="small muted">Items come from your recipes: food ingredients, prep recipes (not builds that make one portion to order) and items sold as is, such as cookies. Item sales must be imported by day for the estimates to work.</p>
        </>
      )}
    </div>
  );
}
