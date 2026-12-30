import type { Metadata } from "next";
import { getScheduleSettings, linkedNames, listRoster } from "@/server/services/schedule";
import { requireLocationCtx } from "@/server/session";
import { saveScheduleSettingsAction } from "../actions";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Schedule setup" };

export default async function ScheduleSetup({ params }: PageProps<"/l/[locationId]/schedule/settings">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "ops:manage");
  const [s, roster, linked] = await Promise.all([getScheduleSettings(db, ctx), listRoster(db, ctx), linkedNames(db, ctx)]);
  const noLogin = roster.map((r) => r.name).filter((n) => !linked.includes(n));
  return (
    <div className="stack">
      <div>
        <h1>Schedule setup</h1>
        <p className="muted">Positions and their colors, one-click shift times, your labor target, who can be scheduled, and who approves shift swaps.</p>
      </div>
      <SettingsForm
        action={saveScheduleSettingsAction.bind(null, locationId)}
        values={{ positions: s.positions, presets: s.presets, laborTargetPct: s.laborTargetPct ? String(Number(s.laborTargetPct)) : "", overtimeAfter: String(Number(s.overtimeAfter)), dayStart: s.dayStart, dayEnd: s.dayEnd, swapNeedsApproval: s.swapNeedsApproval, requireLogin: s.requireLogin }}
        noLogin={noLogin}
        employeesHref={`/l/${locationId}/schedule/employees`}
      />
    </div>
  );
}
