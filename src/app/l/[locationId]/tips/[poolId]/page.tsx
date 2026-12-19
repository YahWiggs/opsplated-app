import type { Metadata } from "next";
import Link from "next/link";
import { shortDate, usd } from "@/lib/format";
import { can } from "@/server/access";
import { getTipPool } from "@/server/services/tips";
import { requireLocationCtx } from "@/server/session";
import { PoolActions } from "./PoolActions";

export const metadata: Metadata = { title: "Tip split" };

const METHOD: Record<string, string> = { hours: "By hours worked", even: "Evenly", custom: "Amounts entered by hand" };

export default async function TipPool({ params }: PageProps<"/l/[locationId]/tips/[poolId]">) {
  const { locationId, poolId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "labor:read");
  const { pool, shares } = await getTipPool(db, ctx, poolId);
  const dates = pool.startDate === pool.endDate ? shortDate(pool.startDate) : `${shortDate(pool.startDate)} – ${shortDate(pool.endDate)}`;
  return (
    <div className="stack">
      <div>
        <Link href={`/l/${locationId}/tips`} className="small">← Tips</Link>
        <h1>
          {pool.kind === "catering" ? "Catering tip" : "In-store tips"} · {dates}{" "}
          {pool.status === "paid" ? <span className="pill ok">Paid</span> : <span className="pill warn">Not paid</span>}
        </h1>
        {pool.label && <p className="muted">{pool.label}</p>}
      </div>
      <div className="cards">
        <div className="card stat"><div className="label">Tips</div><div className="value">{usd(pool.totalTips)}</div><div className="note">{METHOD[pool.method]}</div></div>
        <div className="card stat"><div className="label">People</div><div className="value">{shares.length}</div><div className="note">{pool.kind === "catering" ? "Only staff on this order" : "Everyone who shared"}</div></div>
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Name</th><th className="num">Hours</th><th className="num">Share</th></tr></thead>
          <tbody>
            {shares.map((s) => (
              <tr key={s.id}><td>{s.name}</td><td className="num muted">{s.hours ? Number(s.hours).toFixed(2) : ""}</td><td className="num"><b>{usd(s.amount)}</b></td></tr>
            ))}
            <tr><td><b>Total</b></td><td></td><td className="num"><b>{usd(pool.totalTips)}</b></td></tr>
          </tbody>
        </table>
      </div>
      {pool.notes && <div className="card"><b>Notes</b><p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0" }}>{pool.notes}</p></div>}
      {pool.paidAt && <p className="small muted">Marked paid {pool.paidAt.toLocaleDateString("en-US")}.</p>}
      {can(ctx.role, "labor:manage") && <PoolActions locationId={locationId} poolId={pool.id} paid={pool.status === "paid"} />}
    </div>
  );
}
