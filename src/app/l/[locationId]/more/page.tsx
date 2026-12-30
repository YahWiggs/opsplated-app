import Link from "next/link";
import { KITCHEN_TABS, kitchenPermission } from "@/domain/permissions";
import { can } from "@/server/access";
import { navAccess } from "@/server/navAccess";
import { billingEnabled } from "@/server/stripe";
import { requireLocationCtx } from "@/server/session";

const KITCHEN_LINKS: Record<(typeof KITCHEN_TABS)[number], string> = {
  temps: "Temp logs",
  prep: "Prep sheet",
  waste: "Waste",
  schedule: "Schedule",
  requests: "Employee requests",
  checklists: "Checklists",
  orders: "Order guide",
  log: "Manager log book",
};

export default async function More({ params }: PageProps<"/l/[locationId]/more">) {
  const { locationId } = await params;
  const { ctx, viewing } = await requireLocationCtx(locationId);
  const a = navAccess(ctx);
  const manage = can(ctx, "ops:manage");
  const base = `/l/${locationId}`;
  const main = [
    a.sales && <Link key="s" href={`${base}/sales`}>Sales</Link>,
    a.sales && <Link key="si" href={`${base}/sales/items`}>Item sales</Link>,
    a.invoices && <Link key="i" href={`${base}/invoices`}>Invoices</Link>,
    a.inventory && <Link key="inv" href={a.inventoryManage ? `${base}/inventory` : `${base}/inventory/counts`}>Inventory</Link>,
    a.recipes && <Link key="r" href={`${base}/recipes`}>Recipes</Link>,
    a.reports && <Link key="pr" href={`${base}/reports`}>Purchasing report</Link>,
    a.reports && <Link key="fc" href={`${base}/reports/food-cost`}>Food cost</Link>,
    a.labor && <Link key="l" href={`${base}/labor`}>Labor</Link>,
    a.labor && <Link key="t" href={`${base}/tips`}>Tip tracker</Link>,
  ].filter(Boolean);
  const kitchen = [
    ...KITCHEN_TABS.filter((t) => manage || can(ctx, kitchenPermission(t))).map((t) => <Link key={t} href={t === "schedule" ? `${base}/schedule` : t === "requests" ? `${base}/schedule/requests` : `${base}/kitchen/${t}`}>{KITCHEN_LINKS[t]}</Link>),
    manage && <Link key="emp" href={`${base}/schedule/employees`}>Employees</Link>,
    a.reports && <Link key="f" href={`${base}/kitchen/forecast`}>Sales forecast</Link>,
    manage && <Link key="e" href={`${base}/kitchen/eod`}>End of day</Link>,
    a.reports && <Link key="b" href={`${base}/kitchen/budget`}>Budget and upcoming expenses</Link>,
  ].filter(Boolean);
  return (
    <div className="stack">
      <h1>More</h1>
      {main.length > 0 && <div className="card stack">{main}</div>}
      {kitchen.length > 0 && (
        <>
          <h2>Kitchen</h2>
          <div className="card stack">{kitchen}</div>
        </>
      )}
      <div className="card stack">
        {a.team && <Link href={`${base}/team`}>Team and logins</Link>}
        {a.settings && <Link href={`${base}/settings`}>Settings</Link>}
        {ctx.role === "owner" && billingEnabled() && <Link href={`/billing/${locationId}`}>Billing</Link>}
        {viewing ? <span className="muted">Account and security (off while you view as someone else)</span> : <Link href="/account">Account and security</Link>}
      </div>
    </div>
  );
}
