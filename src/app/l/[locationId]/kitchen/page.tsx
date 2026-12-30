import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { KITCHEN_TABS, KitchenTab, kitchenPermission } from "@/domain/permissions";
import { checklistDay, kitchenAlerts, orderSheet, salesForecast } from "@/server/services/kitchen";
import { onlyAssigned } from "@/server/services/checklistAssignments";
import { prepSheetProgress } from "@/server/services/prepSheets";
import { getKitchenSettings, listBudgetItems, listCheckpoints, listRequests, locationToday, readingsForDate, shiftsForWeek, wasteBetween } from "@/server/services/ops";
import { requestsWaiting } from "@/server/services/shiftSwaps";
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
  const manage = can(ctx, "ops:manage");
  const seeBudget = can(ctx, "reports:read");
  const seeNumbers = seeBudget;
  const tab = (k: KitchenTab) => manage || can(ctx, kitchenPermission(k));
  const [checkpoints, readings, prep, shifts, waste, requests, budget, settings, alerts, lists, order, [forecast]] = await Promise.all([
    listCheckpoints(db, ctx),
    readingsForDate(db, ctx, today),
    prepSheetProgress(db, ctx, today),
    shiftsForWeek(db, ctx, weekStart),
    wasteBetween(db, ctx, weekStart, today),
    listRequests(db, ctx),
    seeBudget ? listBudgetItems(db, ctx) : Promise.resolve([]),
    getKitchenSettings(db, ctx),
    kitchenAlerts(db, ctx),
    checklistDay(db, ctx, today).then((all) => onlyAssigned(db, ctx, all)),
    orderSheet(db, ctx, today),
    seeNumbers ? salesForecast(db, ctx, today, 1) : Promise.resolve([]),
  ]);
  const show = (k: string) => !settings.hidden.has(k) && ((KITCHEN_TABS as readonly string[]).includes(k) ? tab(k as KitchenTab) : true);
  const tasksTotal = lists.reduce((t, l) => t + l.tasks.length, 0);
  const tasksDone = lists.reduce((t, l) => t + l.doneCount, 0);
  const toOrder = order.filter((o) => Number(o.orderQty ?? o.suggested ?? 0) > 0).length;
  const checkedToday = new Set(readings.map((r) => r.r.checkpointId));
  const outToday = readings.filter((r) => !r.r.inRange).length;
  const waiting = await requestsWaiting(db, ctx);
  const pending = requests.filter((r) => r.status === "pending" && r.submittedBy === ctx.userId).length;
  const todayShifts = shifts.filter((s) => s.shiftDate === today);
  const b = budgetSummary(budget, today, addDays(today, 90));
  const base = `/l/${locationId}/kitchen`;

  const tile = (href: string, title: string, value: string, note: string, tone?: "bad" | "warn") => (
    <Link href={href.startsWith("/") ? href : `${base}/${href}`} className="card stat" style={{ textDecoration: "none", borderColor: tone === "bad" ? "#e7a39d" : tone === "warn" ? "#edc77a" : undefined }}>
      <div className="label">{title}</div>
      <div className="value" style={{ fontSize: 32 }}>{value}</div>
      <div className="note">{note}</div>
    </Link>
  );

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>Kitchen</h1>
          <p className="muted">Today&apos;s checks, prep and staffing in one place.</p>
        </div>
        {manage && <Link className="btn small secondary" href={`${base}/settings`}>Kitchen settings</Link>}
      </div>
      {alerts.length > 0 && (
        <div className="card stack" style={{ gap: 8 }}>
          <strong>Needs attention</strong>
          <div className="alert-list">
            {alerts.map((a, i) => (
              <Link key={i} href={`${base}/${a.href}`} className={`notice ${a.tone}`}>
                <span aria-hidden>{a.tone === "bad" ? "⚠" : "•"}</span> <span>{a.text}</span>
              </Link>
            ))}
          </div>
        </div>
      )}
      <div className="cards">
        {show("temps") && tile(
          "temps",
          "Temp logs",
          checkpoints.length ? `${checkedToday.size}/${checkpoints.length}` : "Set up",
          checkpoints.length ? (outToday ? `${outToday} out of range today` : "items checked today") : "add the items you temp",
          outToday ? "bad" : checkpoints.length && checkedToday.size < checkpoints.length ? "warn" : undefined,
        )}
        {show("prep") && tile("prep", "Prep sheet", !prep.created ? "Create" : !prep.counted ? "Count" : `${prep.made}/${prep.toMake}`, !prep.created ? "today's prep sheet" : !prep.counted ? "enter what's on hand" : "items made today")}
        {show("checklists") && tile("checklists", "Checklists", tasksTotal ? `${tasksDone}/${tasksTotal}` : "Set up", tasksTotal ? "tasks done today" : "opening, closing, cleaning")}
        {show("schedule") && tile(`/l/${locationId}/schedule`, "Schedule", String(todayShifts.length), `on today · ${shifts.length} shifts this week`)}
        {show("requests") && tile(`/l/${locationId}/schedule/requests`, "Employee requests", String(waiting.asked || (manage ? waiting.toApprove : pending)), waiting.asked ? "asking you to cover a shift" : manage ? "waiting for your answer" : "of yours pending", waiting.asked || waiting.toApprove ? "warn" : undefined)}
        {show("waste") && (seeNumbers
          ? tile("waste", "Waste", usd(sum(waste.map((w) => D(w.estimatedCost ?? 0))).toFixed(2), 0), `${waste.length} entries this week`)
          : tile("waste", "Waste", String(waste.length), "entries this week"))}
        {show("orders") && tile("orders", "Order guide", order.length ? String(toOrder) : "Set up", order.length ? "items to order today" : "add items and pars")}
        {seeNumbers && show("forecast") && tile("forecast", "Sales forecast", forecast?.forecast ? usd(forecast.forecast.toFixed(2), 0) : "—", forecast?.forecast ? "expected today" : "needs daily sales")}
        {show("log") && tile("log", "Manager log book", "Notes", "shift notes for the next manager")}
        {manage && show("eod") && tile("eod", "End of day", "Close out", "today's numbers and sign-off")}
        {seeBudget && show("budget") && tile("budget", "Budget", usd(b.next90Total.toFixed(2), 0), `due in 90 days · ${b.openCount} open items`, b.overdueCount ? "warn" : undefined)}
      </div>
    </div>
  );
}
