import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { shortDate } from "@/lib/format";
import { hoursByStaff, salesForRange } from "@/server/services/labor";
import { listStaff } from "@/server/services/staff";
import { requireLocationCtx } from "@/server/session";
import { TipPoolForm } from "./TipPoolForm";

export const metadata: Metadata = { title: "Split tips" };

export default async function NewTipPool({ params, searchParams }: PageProps<"/l/[locationId]/tips/new">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, "labor:manage");
  const kind = sp.kind === "catering" ? "catering" : "in_store";
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const start = typeof sp.start === "string" ? normalizeDate(sp.start) : null;
  const endRaw = typeof sp.end === "string" ? normalizeDate(sp.end) : null;
  const end = kind === "catering" ? start : endRaw && start && endRaw >= start ? endRaw : start;
  const title = kind === "catering" ? "Split a catering tip" : "Split in-store tips";

  if (!start || !end) {
    return (
      <div className="stack">
        <div><Link href={`/l/${locationId}/tips`} className="small">← Tips</Link><h1>{title}</h1></div>
        <form method="get" className="card stack">
          <input type="hidden" name="kind" value={kind} />
          {kind === "catering" ? (
            <label className="field">Date of the catering order<input type="date" name="start" defaultValue={today} required /></label>
          ) : (
            <div className="grid2">
              <label className="field">First day<input type="date" name="start" defaultValue={today} required /></label>
              <label className="field">Last day (same day for a daily split)<input type="date" name="end" defaultValue={today} /></label>
            </div>
          )}
          <p className="small muted">
            {kind === "catering"
              ? "Next you pick only the people who worked this order, and the tip is split among them."
              : "Next we fill in each person's hours from approved labor for these dates, and the tips recorded in sales, so you can check and split."}
          </p>
          <button className="btn" style={{ justifySelf: "start" }}>Next</button>
        </form>
      </div>
    );
  }

  const [staff, hours, sales] = await Promise.all([listStaff(db, ctx), hoursByStaff(db, ctx, start, end), salesForRange(db, ctx, start, end)]);
  return (
    <div className="stack">
      <div>
        <Link href={`/l/${locationId}/tips/new?kind=${kind}`} className="small">← Change dates</Link>
        <h1>{title} · {start === end ? shortDate(start) : `${shortDate(start)} – ${shortDate(end)}`}</h1>
      </div>
      <TipPoolForm
        locationId={locationId}
        kind={kind}
        startDate={start}
        endDate={end}
        staff={staff.map((s) => ({ id: s.id, name: s.name, jobTitle: s.jobTitle, hours: hours.get(s.id) ?? null }))}
        salesTips={kind === "in_store" && Number(sales.tips) > 0 ? sales.tips : null}
        salesTipsPartial={!sales.complete}
      />
    </div>
  );
}
