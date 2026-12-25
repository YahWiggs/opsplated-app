import type { Metadata } from "next";
import { getStaffingNeeds, pastWeeks } from "@/server/services/autofill";
import { locationToday } from "@/server/services/ops";
import { getScheduleSettings } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { addDays } from "@/domain/sales/sales";
import { StaffingForm } from "./StaffingForm";

export const metadata: Metadata = { title: "Staffing needs" };

export default async function StaffingPage({ params }: PageProps<"/l/[locationId]/schedule/staffing">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "ops:manage");
  const { loc, weekStart } = await locationToday(db, ctx);
  const [needs, settings, weeks] = await Promise.all([
    getStaffingNeeds(db, ctx),
    getScheduleSettings(db, ctx),
    // This week and next can be read too, if they're already written.
    pastWeeks(db, ctx, addDays(weekStart, 14)),
  ]);
  return (
    <div className="stack">
      <div>
        <h1>Staffing needs</h1>
        <p className="muted">How many people each shift needs, by day. Auto-fill on the Week page uses this to draft your schedule.</p>
      </div>
      <StaffingForm locationId={locationId} needs={needs} positions={settings.positions} presets={settings.presets} weeks={weeks} weekStartsOn={loc.weekStart} />
    </div>
  );
}
