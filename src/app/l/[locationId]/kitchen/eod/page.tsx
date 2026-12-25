import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { endOfDay } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { clockLabel } from "@/domain/ops";
import { addDays } from "@/domain/sales/sales";
import { saveEndOfDayAction } from "../extraActions";
import { LOG_CATEGORY_LABEL } from "../labels";
import { PrintButton } from "../ui";
import { EodForm } from "./EodForm";

export const metadata: Metadata = { title: "End of day" };

export default async function EndOfDay({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/eod">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, "ops:manage");
  const { today, loc } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;
  const d = await endOfDay(db, ctx, date);
  const manage = can(ctx, "ops:manage");
  const time = (t: Date) => t.toLocaleString("en-US", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: loc.timezone });
  const base = `/l/${locationId}/kitchen`;
  const vsForecast = d.netSales && d.forecast ? Number(d.netSales) - Number(d.forecast) : null;
  const splh = d.netSales && Number(d.scheduledHours) ? Number(d.netSales) / Number(d.scheduledHours) : null;

  const stat = (label: string, value: string, note?: string, tone?: "bad" | "ok") => (
    <div className="card stat" style={{ borderColor: tone === "bad" ? "#e7a39d" : undefined }}>
      <div className="label">{label}</div>
      <div className="value" style={{ fontSize: 28 }}>{value}</div>
      {note && <div className="note">{note}</div>}
    </div>
  );

  return (
    <div className="stack">
      <p className="small no-print"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>End of day</h1>
          <p className="muted">{loc.name} · {shortDate(date)}{d.report?.signedAt ? ` · signed by ${d.report.initials} ${time(d.report.signedAt)}` : " · not signed yet"}</p>
        </div>
        <div className="row no-print">
          <Link className="btn small secondary" href={`?date=${addDays(date, -1)}`}>← Day before</Link>
          {date < today && <Link className="btn small secondary" href={`?date=${addDays(date, 1)}`}>Next day →</Link>}
          <PrintButton />
        </div>
      </div>

      <div className="cards">
        {can(ctx, "reports:read") && stat("Net sales", d.netSales ? usd(d.netSales, 0) : "—", d.netSales ? (vsForecast !== null ? `${vsForecast >= 0 ? "+" : "−"}${usd(Math.abs(vsForecast).toFixed(2), 0)} vs forecast` : undefined) : d.forecast ? `forecast ${usd(d.forecast, 0)} · import sales to fill in` : "import sales to fill in")}
        {stat("Scheduled hours", d.scheduledHours, `${d.shifts.length} shifts${splh ? ` · ${usd(splh.toFixed(2), 0)} sales per labor hour` : ""}`)}
        {stat("Temp checks", `${d.checksDone}/${d.checksTotal}`, `${d.readings} readings · ${d.outOfTemp.length} out of temp${d.signoff ? ` · signed ${d.signoff.initials}` : ""}`, d.outOfTemp.length ? "bad" : undefined)}
        {stat("Prep", d.prepTotal ? `${d.prepDone}/${d.prepTotal}` : "—", "items made")}
        {stat("Waste", usd(d.wasteCost, 0), `${d.wasteCount} entries`)}
        {d.report?.cashOverShort && stat("Cash over / short", usd(d.report.cashOverShort), d.report.deposit ? `deposit ${usd(d.report.deposit)}` : undefined, Number(d.report.cashOverShort) < 0 ? "bad" : undefined)}
      </div>

      {d.checklists.length > 0 && (
        <div className="card">
          <strong>Checklists:</strong> {d.checklists.map((c) => `${c.name} ${c.done}/${c.total}`).join(" · ")}
        </div>
      )}

      {d.outOfTemp.length > 0 && (
        <div className="card stack" style={{ gap: 4 }}>
          <strong>Out of temp</strong>
          {d.outOfTemp.map((o, i) => <div key={i} className="small">{o.name}: {Number(o.tempF)}°F · {o.action}</div>)}
        </div>
      )}

      {d.shifts.length > 0 && (
        <div className="card stack" style={{ gap: 4 }}>
          <strong>Who worked</strong>
          <div className="small">{d.shifts.map((s) => `${s.employeeName} ${clockLabel(s.startTime)}–${clockLabel(s.endTime)}`).join(" · ")}</div>
        </div>
      )}

      {d.log.length > 0 && (
        <div className="card stack" style={{ gap: 4 }}>
          <strong>Manager log</strong>
          {d.log.map((e) => <div key={e.id} className="small"><span className="pill">{LOG_CATEGORY_LABEL[e.category] ?? e.category}</span> {e.body}{e.initials ? ` (${e.initials})` : ""}</div>)}
        </div>
      )}

      {d.report?.notes && !manage && <div className="card"><strong>Notes:</strong> <span style={{ whiteSpace: "pre-wrap" }}>{d.report.notes}</span></div>}

      {manage && (
        <>
          <h2 className="no-print">Close out the day</h2>
          {d.report?.notes && <div className="card print-only"><strong>Notes:</strong> {d.report.notes}</div>}
          <EodForm
            key={date}
            action={saveEndOfDayAction.bind(null, locationId, date)}
            initial={{ cashOverShort: d.report?.cashOverShort ?? null, deposit: d.report?.deposit ?? null, notes: d.report?.notes ?? null, initials: d.report?.initials ?? null, signed: !!d.report?.signedAt }}
          />
        </>
      )}
    </div>
  );
}
