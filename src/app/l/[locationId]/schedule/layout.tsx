import { can } from "@/server/access";
import { requestsWaiting } from "@/server/services/shiftSwaps";
import { requireLocationCtx } from "@/server/session";
import { ScheduleTabs } from "./ScheduleTabs";

export default async function ScheduleLayout({ children, params }: LayoutProps<"/l/[locationId]/schedule">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:schedule", "kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const see = manage || can(ctx, "kitchen:schedule");
  const waiting = await requestsWaiting(db, ctx);
  const tabs = [
    see && { href: "", label: "Week" },
    see && { href: "/day", label: "Day" },
    { href: "/requests", label: "Requests", count: waiting.asked + waiting.toApprove },
    (manage || can(ctx, "labor:read")) && { href: "/employees", label: "Employees" },
    manage && { href: "/staffing", label: "Staffing" },
    manage && { href: "/settings", label: "Setup" },
  ].filter((t): t is { href: string; label: string; count?: number } => !!t);
  return (
    <div className="stack">
      <ScheduleTabs base={`/l/${locationId}/schedule`} tabs={tabs} />
      {children}
    </div>
  );
}
