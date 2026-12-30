import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { logEntries } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { addDays } from "@/domain/sales/sales";
import { addLogEntryAction, deleteLogEntryAction } from "../extraActions";
import { LOG_CATEGORY_LABEL } from "../labels";
import { ActionButton } from "../ui";
import { LogForm } from "./LogForm";

export const metadata: Metadata = { title: "Manager log book" };

export default async function LogBook({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/log">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:log", "ops:manage"]);
  const { today, loc } = await locationToday(db, ctx);
  const category = typeof sp.type === "string" && sp.type in LOG_CATEGORY_LABEL ? sp.type : null;
  const entries = (await logEntries(db, ctx, addDays(today, -29), today)).filter((e) => !category || e.category === category);
  const dates = [...new Set(entries.map((e) => e.businessDate))];
  const manage = can(ctx, "ops:manage");
  const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: loc.timezone });
  const base = `/l/${locationId}/kitchen`;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Manager log book</h1>
      <p className="muted">Shift notes for the next manager: repairs, staff issues, guest complaints, deliveries. Last 30 days.</p>
      {can(ctx, "kitchen:log") && <LogForm action={addLogEntryAction.bind(null, locationId)} />}
      <div className="row">
        <Link className={`btn small ${category ? "secondary" : ""}`} href="?">All</Link>
        {Object.entries(LOG_CATEGORY_LABEL).map(([k, v]) => <Link key={k} className={`btn small ${category === k ? "" : "secondary"}`} href={`?type=${k}`}>{v}</Link>)}
      </div>
      {entries.length === 0 && <div className="card muted">No notes{category ? " of this type" : ""} in the last 30 days.</div>}
      {dates.map((d) => (
        <div key={d} className="stack" style={{ gap: 8 }}>
          <h3 style={{ margin: 0 }}>{d === today ? "Today" : shortDate(d)}</h3>
          {entries.filter((e) => e.businessDate === d).map((e) => (
            <div key={e.id} className="card stack" style={{ gap: 6 }}>
              <div className="spread">
                <span className="row" style={{ gap: 8 }}>
                  <span className="pill">{LOG_CATEGORY_LABEL[e.category] ?? e.category}</span>
                  <span className="small muted">{time(e.createdAt)}{e.initials ? ` · ${e.initials}` : ""}</span>
                </span>
                {(manage || e.authorId === ctx.userId) && <ActionButton run={deleteLogEntryAction.bind(null, locationId, e.id)} label="Delete" confirm="Delete note?" />}
              </div>
              <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{e.body}</p>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
