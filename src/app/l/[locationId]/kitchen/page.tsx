import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { listBudgetItems, listCheckpoints, listRequests, locationToday, prepChart, readingsForDate, shiftsForWeek, wasteBetween } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { usd } from "@/lib/format";
import { budgetSummary } from "@/domain/ops";
import { D, sum } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";

export const metadata: Metadata = { title: "Kitchen" };

export default async function Kitchen({ params }: PageProps<"/l/[locationId]/kitchen">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { today, weekStart } = await locationToday(db, ctx);
  const manage = can(ctx.role, "ops:manage");
  const seeBudget = can(ctx.role, "reports:read");
  const [checkpoints, readings, prep, shifts, waste, requests, budget] = await Promise.all([
    listCheckpoints(db, ctx),
    readingsForDate(db, ctx, today),
    prepChart(db, ctx, today),
    shiftsForWeek(db, ctx, weekStart),
    wasteBetween(db, ctx, weekStart, today),
    listRequests(db, ctx),
    seeBudget ? listBudgetItems(db, ctx) : Promise.resolve([]),
  ]);
  const checkedToday = new Set(readings.map((r) => r.r.checkpointId));
  const outToday = readings.filter((r) => !r.r.inRange).length;
  const pending = requests.filter((r) => r.status === "pending" && (manage || r.submittedBy === ctx.userId)).length;
  const todayShifts = shifts.filter((s) => s.shiftDate === today);
  const b = budgetSummary(budget, today, addDays(today, 90));
  const base = `/l/${locationId}/kitchen`;

  const tile = (href: string, title: string, value: string, note: string, tone?: "bad" | "warn") => (
    <Link href={`${base}/${href}`} className="card stat" style={{ textDecoration: "none", borderColor: tone === "bad" ? "#e7a39d" : tone === "warn" ? "#edc77a" : undefined }}>
      <div className="label">{title}</div>
      <div className="value" style={{ fontSize: 32 }}>{value}</div>
      <div className="note">{note}</div>
    </Link>
  );

  return (
    <div className="stack">
      <h1>Kitchen</h1>
      <p className="muted">Today&apos;s checks, prep and staffing in one place.</p>
      <div className="cards">
        {tile(
          "temps",
          "Temp logs",
          checkpoints.length ? `${checkedToday.size}/${checkpoints.length}` : "Set up",
          checkpoints.length ? (outToday ? `${outToday} out of range today` : "units checked today") : "add the units you check",
          outToday ? "bad" : checkpoints.length && checkedToday.size < checkpoints.length ? "warn" : undefined,
        )}
        {tile(
          "prep",
          "Prep chart",
          prep.length ? `${prep.filter((p) => p.done).length}/${prep.length}` : "Set up",
          prep.length ? "items done today" : "add prep items and pars",
        )}
        {tile("schedule", "Schedule", String(todayShifts.length), `on today · ${shifts.length} shifts this week`)}
        {tile("waste", "Waste", usd(sum(waste.map((w) => D(w.estimatedCost ?? 0))).toFixed(2), 0), `${waste.length} entries this week`)}
        {tile("requests", "Employee requests", String(pending), manage ? "waiting for your answer" : "of yours pending", pending && manage ? "warn" : undefined)}
        {seeBudget && tile("budget", "Budget", usd(b.next90Total.toFixed(2), 0), `due in 90 days · ${b.openCount} open items`, b.overdueCount ? "warn" : undefined)}
      </div>
    </div>
  );
}
