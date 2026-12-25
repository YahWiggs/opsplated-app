import type { Metadata } from "next";
import Link from "next/link";
import { StatusPill, shortDate } from "@/lib/format";
import { can } from "@/server/access";
import { DeleteRecordButton } from "@/components/DeleteRecordButton";
import { getItemSalesImport } from "@/server/services/itemSales";
import { canOfferSalesDelete } from "@/server/services/sales";
import { listMenuItems, listModifiers } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { ItemSalesActions, NameMapper } from "./ItemSalesReview";

export const metadata: Metadata = { title: "Item sales import" };

export default async function ItemSalesImport({ params }: PageProps<"/l/[locationId]/sales/items/[importId]">) {
  const { locationId, importId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["sales:import", "sales:approve", "reports:read"]);
  const view = await getItemSalesImport(db, ctx, importId).catch(() => null);
  if (!view) return <div className="card">Import not found. <Link href={`/l/${locationId}/sales/items`}>Back</Link></div>;
  const [items, mods] = await Promise.all([listMenuItems(db, ctx), listModifiers(db, ctx)]);
  const label = new Map<string, string>();
  const options = [
    ...items.map(({ item }) => ({ value: `menu:${item.id}`, label: `${item.name}${item.recipeId ? "" : " (no recipe yet)"}` })),
    ...mods.map((m) => ({ value: `modifier:${m.id}`, label: `Modifier: ${m.name}` })),
    { value: "ignore:", label: "Not food (ignore)" },
  ];
  for (const o of options) label.set(o.value, o.label);
  const totalSales = view.names.reduce((s, n) => s + (n.netSales ?? 0), 0);
  const runningTotals = view.names.reduce<number[]>((acc, n) => [...acc, (acc.at(-1) ?? 0) + (n.netSales ?? 0)], []);
  const rows = view.names.map((n, i) => {
    const t = n.target;
    const target = t ? (t.ignored ? "ignore:" : t.menuItemId ? `menu:${t.menuItemId}` : `modifier:${t.modifierId}`) : null;
    const runningPct = totalSales > 0 && n.netSales !== null ? (100 * runningTotals[i]) / totalSales : null;
    return { alias: n.alias, rawName: n.rawName, quantity: n.quantity, netSales: n.netSales, runningPct, target, label: target ? label.get(target) ?? null : null };
  });
  const unlinked = rows.filter((r) => !r.target).length;
  const linkedSales = rows.filter((r) => r.target && r.target !== "ignore:").reduce((s, r) => s + (r.netSales ?? 0), 0);
  const foodSales = rows.filter((r) => r.target !== "ignore:").reduce((s, r) => s + (r.netSales ?? 0), 0);
  const imp = view.import;
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/sales/items`}>← Item sales</Link></p>
      <div className="spread">
        <h1>Item sales {shortDate(imp.startDate)}{imp.endDate !== imp.startDate ? ` – ${shortDate(imp.endDate)}` : ""}</h1>
        <div className="row">
          <StatusPill status={imp.status} />
          {canOfferSalesDelete(ctx, imp.status, imp.createdBy) && (
            <DeleteRecordButton
              kind="item-sales"
              locationId={locationId}
              id={imp.id}
              label="this item sales import"
              approved={imp.status === "approved"}
              redirectTo={`/l/${locationId}/sales/items`}
            />
          )}
        </div>
      </div>
      <p className="small muted">
        {view.lineCount} rows · {rows.length} different items{unlinked ? ` · ${unlinked} not linked to a menu item` : ""}
        {foodSales > 0 && <> · <strong>{((100 * linkedSales) / foodSales).toFixed(1)}% of food sales linked</strong></>}
      </p>
      {unlinked > 0 && <p className="notice warn">Link each POS name to a menu item, a modifier, or mark it as not food. Unlinked items lower theoretical cost coverage. You can still approve now and link later.</p>}
      <NameMapper locationId={locationId} rows={rows} options={options} canMap={can(ctx, "inventory:manage")} />
      {imp.status === "needs_review" && can(ctx, "sales:approve") && (
        <ItemSalesActions locationId={locationId} id={imp.id} version={imp.version} overlaps={view.overlaps.map((o) => `${shortDate(o.startDate)} – ${shortDate(o.endDate)}`)} />
      )}
    </div>
  );
}
