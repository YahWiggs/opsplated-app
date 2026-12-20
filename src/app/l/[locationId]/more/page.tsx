import Link from "next/link";
import { can } from "@/server/access";
import { requireLocationCtx } from "@/server/session";

export default async function More({ params }: PageProps<"/l/[locationId]/more">) {
  const { locationId } = await params;
  const { ctx } = await requireLocationCtx(locationId);
  const base = `/l/${locationId}`;
  return (
    <div className="stack">
      <h1>More</h1>
      <div className="card stack">
        <Link href={`${base}/sales`}>Sales</Link>
        <Link href={`${base}/sales/items`}>Item sales</Link>
        <Link href={`${base}/inventory`}>Inventory</Link>
        <Link href={`${base}/recipes`}>Recipes</Link>
        <Link href={`${base}/reports`}>Purchasing report</Link>
        <Link href={`${base}/reports/food-cost`}>Food cost</Link>
        {can(ctx.role, "labor:read") && <Link href={`${base}/labor`}>Labor</Link>}
        {can(ctx.role, "labor:read") && <Link href={`${base}/tips`}>Tip tracker</Link>}
      </div>
      <h2>Kitchen</h2>
      <div className="card stack">
        <Link href={`${base}/kitchen/temps`}>Temp logs</Link>
        <Link href={`${base}/kitchen/prep`}>Prep chart</Link>
        <Link href={`${base}/kitchen/waste`}>Waste</Link>
        <Link href={`${base}/kitchen/schedule`}>Schedule</Link>
        <Link href={`${base}/kitchen/requests`}>Employee requests</Link>
        <Link href={`${base}/kitchen/checklists`}>Checklists</Link>
        <Link href={`${base}/kitchen/orders`}>Order guide</Link>
        <Link href={`${base}/kitchen/forecast`}>Sales forecast</Link>
        <Link href={`${base}/kitchen/log`}>Manager log book</Link>
        <Link href={`${base}/kitchen/eod`}>End of day</Link>
        {can(ctx.role, "reports:read") && <Link href={`${base}/kitchen/budget`}>Budget and upcoming expenses</Link>}
      </div>
      <div className="card stack">
        {can(ctx.role, "settings:manage") && <Link href={`${base}/settings`}>Settings</Link>}
        <Link href="/account">Account and security</Link>
      </div>
    </div>
  );
}
