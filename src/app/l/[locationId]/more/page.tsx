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
        {can(ctx.role, "settings:manage") && <Link href={`${base}/settings`}>Settings</Link>}
        <Link href="/account">Account and security</Link>
      </div>
    </div>
  );
}
