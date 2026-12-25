import type { Metadata } from "next";
import Link from "next/link";
import { DISPLAY_UNITS } from "@/domain/inventory/units";
import { shortDate, usd } from "@/lib/format";
import { showQty, showUnitCost } from "@/lib/units";
import { can } from "@/server/access";
import { casePacks, getCountSheet } from "@/server/services/counts";
import { unitsOf } from "@/server/services/inventory";
import { requireLocationCtx } from "@/server/session";
import { CountSheet } from "./CountSheet";
import { VoidCount } from "./VoidCount";

export const metadata: Metadata = { title: "Count" };

const TYPE: Record<string, string> = { opening: "Opening count", full: "Full count", spot: "Spot check" };
const SOURCE: Record<string, string> = { average: "Average cost", last_invoice: "Last invoice", manual: "Entered" };

export default async function CountPage({ params }: PageProps<"/l/[locationId]/inventory/counts/[sessionId]">) {
  const { locationId, sessionId } = await params;
  const { ctx, db, viewing } = await requireLocationCtx(locationId, ["inventory:count", "inventory:approve", "inventory:manage"]);
  const sheet = await getCountSheet(db, ctx, sessionId).catch(() => null);
  if (!sheet) return <div className="card">Count not found. <Link href={`/l/${locationId}/inventory/counts`}>Back</Link></div>;
  const { session, lines, previous } = sheet;
  const back = <p className="small"><Link href={`/l/${locationId}/inventory/counts`}>← Counts</Link></p>;
  const header = (
    <div className="spread">
      <h1>{TYPE[session.type]}: close of {shortDate(session.businessDate)}</h1>
      {session.status === "approved" && (session.type === "spot" ? <span className="pill ok">Approved</span> : session.complete ? <span className="pill ok">Complete</span> : <span className="pill bad">Incomplete</span>)}
      {session.status === "voided" && <span className="pill">Discarded</span>}
    </div>
  );

  if (session.status === "draft") {
    if (!can(ctx, "inventory:count")) return <div className="stack">{back}{header}<p className="muted">This count is in progress.</p></div>;
    const packs = await casePacks(db, ctx, lines.map((l) => l.ing.id), new Map(lines.map((l) => [l.ing.id, l.line.caseSizeBase])));
    return (
      <div className="stack">
        {back}
        {header}
        <CountSheet
          locationId={locationId}
          sessionId={session.id}
          version={session.version}
          type={session.type}
          viewOnly={Boolean(viewing)}
          canApprove={can(ctx, "inventory:approve")}
          lines={lines.map(({ line, ing }) => ({
            ingredientId: ing.id,
            name: ing.name,
            storageArea: ing.storageArea,
            units: { ...unitsOf(ing), displayUnit: ing.displayUnit },
            unitChoices: [...new Set([
              ...(packs.get(ing.id)?.innerName ? [packs.get(ing.id)!.innerName!] : []),
              ing.displayUnit ?? ing.baseUnit,
              ...DISPLAY_UNITS[ing.baseUnit],
              ...Object.keys(ing.customUnits ?? {}),
            ])],
            caseSizeBase: line.caseSizeBase,
            pack: packs.get(ing.id) ?? null,
            cases: line.cases,
            partialQuantity: line.partialQuantity,
            partialUnit: line.partialUnit,
            tare: line.tare,
            manualUnitCost: line.manualUnitCost,
            status: line.status,
            quantityBase: line.quantityBase,
            previous: previous.get(ing.id)?.quantity ?? null,
          }))}
        />
      </div>
    );
  }

  return (
    <div className="stack">
      {back}
      {header}
      <div className="cards">
        <div className="card stat"><div className="label">Total value</div><div className="value">{usd(session.totalValue)}</div></div>
        <div className="card stat"><div className="label">Not counted</div><div className="value">{session.missingCount ?? 0}</div></div>
        <div className="card stat"><div className="label">No cost</div><div className="value">{session.missingCost ?? 0}</div></div>
      </div>
      {session.status === "approved" && session.type !== "spot" && !session.complete && (
        <p className="notice warn">This count has items not counted or without a cost, so it cannot be used for actual food cost. Start a new full count for this date after discarding this one if needed.</p>
      )}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Counted</th><th className="num">Unit cost</th><th>Cost from</th><th className="num">Value</th></tr></thead>
          <tbody>
            {lines.map(({ line, ing }) => {
              const units = { ...unitsOf(ing), displayUnit: ing.displayUnit };
              return (
                <tr key={line.id}>
                  <td>{ing.name}</td>
                  <td className="num">{line.status === "counted" ? showQty(line.quantityBase, units) : <span className="pill warn">Not counted</span>}</td>
                  <td className="num">{showUnitCost(line.unitCost, units)}</td>
                  <td>{line.costSource ? SOURCE[line.costSource] : "—"}</td>
                  <td className="num">{usd(line.value)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {session.status === "approved" && can(ctx, "inventory:approve") && <VoidCount locationId={locationId} sessionId={session.id} />}
    </div>
  );
}
