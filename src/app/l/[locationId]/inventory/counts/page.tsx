import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { shortDate, usd } from "@/lib/format";
import { can } from "@/server/access";
import { listCountSessions } from "@/server/services/counts";
import { listIngredients } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";
import { createCountAction } from "../actions";
import { NewCountForm } from "./NewCountForm";

export const metadata: Metadata = { title: "Counts" };

const TYPE: Record<string, string> = { opening: "Opening", full: "Full", spot: "Spot check" };

export default async function Counts({ params }: PageProps<"/l/[locationId]/inventory/counts">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:count", "inventory:approve", "inventory:manage"]);
  const [sessions, ings, [loc]] = await Promise.all([listCountSessions(db, ctx), listIngredients(db, ctx), db.select().from(locations).where(eq(locations.id, ctx.locationId))]);
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const hasBoundary = sessions.some((s) => s.s.status === "approved" && s.s.type !== "spot");
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/inventory`}>← Inventory</Link></p>
      <h1>Counts</h1>
      {can(ctx, "inventory:count") && (ings.length ? (
        <NewCountForm action={createCountAction.bind(null, locationId)} today={today} hasBoundary={hasBoundary} ingredients={ings.map((i) => ({ id: i.id, name: i.name, storageArea: i.storageArea }))} />
      ) : <p className="notice warn">Add ingredients before counting.</p>)}
      <h2>History</h2>
      {sessions.length === 0 ? <div className="card muted">No counts yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Close of</th><th>Type</th><th>Status</th><th className="num">Counted</th><th className="num">Value</th></tr></thead>
            <tbody>
              {sessions.map(({ s, counted, lines }) => (
                <tr key={s.id}>
                  <td><Link href={`/l/${locationId}/inventory/counts/${s.id}`}>{shortDate(s.businessDate)}</Link></td>
                  <td>{TYPE[s.type]}</td>
                  <td>
                    {s.status === "draft" && <span className="pill warn">In progress</span>}
                    {s.status === "voided" && <span className="pill">Voided</span>}
                    {s.status === "approved" && (s.type === "spot" ? <span className="pill ok">Approved</span> : s.complete ? <span className="pill ok">Complete</span> : <span className="pill bad">Incomplete</span>)}
                  </td>
                  <td className="num">{counted} / {lines}</td>
                  <td className="num">{usd(s.totalValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
