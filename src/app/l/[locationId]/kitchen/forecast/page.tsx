import type { Metadata } from "next";
import Link from "next/link";
import { salesForecast } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { dayOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";

export const metadata: Metadata = { title: "Sales forecast" };

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const money = (v: string | null | undefined) => (v ? usd(v, 0) : "—");

export default async function Forecast({ params }: PageProps<"/l/[locationId]/kitchen/forecast">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "reports:read");
  const { today } = await locationToday(db, ctx);
  const [ahead, past] = await Promise.all([salesForecast(db, ctx, today, 14), salesForecast(db, ctx, addDays(today, -14), 14)]);
  const base = `/l/${locationId}/kitchen`;
  const hasHistory = ahead.some((f) => f.forecast) || past.some((f) => f.actual);
  const scored = past.filter((p) => Number(p.actual) > 0 && p.forecast);
  const avgMiss = scored.length ? scored.reduce((t, p) => t + Math.abs(Number(p.actual) - Number(p.forecast!.toFixed(2))) / Number(p.actual), 0) / scored.length : null;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Sales forecast</h1>
      <p className="muted">Each day is the average of the same weekday over the last 4 weeks of daily sales. Use it to set prep, orders and the schedule.</p>
      {!hasHistory && (
        <div className="notice info">No daily sales yet. Import or enter daily sales on <Link href={`/l/${locationId}/sales`}>Sales</Link> and the forecast fills in.</div>
      )}

      <h2>Next 14 days</h2>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Day</th><th className="num">Forecast</th><th className="num">Same day last week</th><th className="num">Weeks used</th></tr></thead>
          <tbody>
            {ahead.map((f) => (
              <tr key={f.date} style={f.date === today ? { background: "var(--warnbg)" } : undefined}>
                <td>{DAY[dayOfWeek(f.date)]} {shortDate(f.date)}{f.date === today ? " (today)" : ""}{f.closed && <span className="small muted"> · {f.closed.startsWith("Closed") ? f.closed : `Closed: ${f.closed}`}</span>}</td>
                <td className="num"><strong>{money(f.forecast?.toFixed(2))}</strong></td>
                <td className="num">{money(f.lastWeek)}</td>
                <td className="num">{(!f.closed && f.basedOn) || "—"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><th>Next 7 days</th><th className="num">{usd(ahead.slice(0, 7).reduce((t, f) => t + Number(f.forecast?.toFixed(2) ?? 0), 0).toFixed(2), 0)}</th><th /><th /></tr>
          </tfoot>
        </table>
      </div>

      <h2>Last 14 days: forecast vs actual</h2>
      {avgMiss !== null && <p className="small muted">The forecast was off by {(avgMiss * 100).toFixed(0)}% on average over these days.</p>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Day</th><th className="num">Forecast</th><th className="num">Actual</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {[...past].reverse().map((f) => {
              const diff = f.actual && f.forecast ? Number(f.actual) - Number(f.forecast.toFixed(2)) : null;
              return (
                <tr key={f.date}>
                  <td>{DAY[dayOfWeek(f.date)]} {shortDate(f.date)}</td>
                  <td className="num">{money(f.forecast?.toFixed(2))}</td>
                  <td className="num">{money(f.actual)}</td>
                  <td className="num" style={{ color: diff === null ? undefined : diff >= 0 ? "var(--ok)" : "var(--bad)" }}>{diff === null ? "—" : `${diff >= 0 ? "+" : "−"}${usd(Math.abs(diff).toFixed(2), 0)}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
