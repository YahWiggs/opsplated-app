import { can } from "@/server/access";
import { timeClockSince } from "@/server/services/timeClock";
import { requireLocationCtx } from "@/server/session";
import { ScheduleTabs } from "./ScheduleTabs";

export default async function ScheduleLayout({ children, params }: LayoutProps<"/l/[locationId]/schedule">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:schedule", "kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const see = manage || can(ctx, "kitchen:schedule");
  const hours = manage || (await timeClockSince(db, ctx)) !== null;
  const tabs = [
    see && { href: "", label: "Week" },
    see && { href: "/day", label: "Day" },
    hours && { href: "/hours", label: "Hours" },
    { href: "/requests", label: "Requests" },
    (manage || can(ctx, "labor:read")) && { href: "/employees", label: "Employees" },
    manage && { href: "/settings", label: "Setup" },
  ].filter((t): t is { href: string; label: string } => !!t);
  return (
    <div className="stack">
      <ScheduleTabs base={`/l/${locationId}/schedule`} tabs={tabs} />
      {children}
    </div>
  );
}
