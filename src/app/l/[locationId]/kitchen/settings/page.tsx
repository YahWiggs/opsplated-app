import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { getKitchenSettings } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { ALERT_KINDS, KITCHEN_FEATURES } from "@/domain/ops";
import { saveAlertsAction, saveFeaturesAction } from "../extraActions";
import { ToggleForm } from "./SettingsForms";

export const metadata: Metadata = { title: "Kitchen settings" };

export default async function KitchenSettings({ params }: PageProps<"/l/[locationId]/kitchen/settings">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "ops:manage");
  const base = `/l/${locationId}/kitchen`;
  if (!can(ctx, "ops:manage")) {
    return <div className="stack"><p className="small"><Link href={base}>← Kitchen</Link></p><div className="notice info">Only owners and managers can change kitchen settings.</div></div>;
  }
  const s = await getKitchenSettings(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Kitchen settings</h1>
      <p className="muted">Everything is optional. Hide what your store doesn&apos;t use and turn off alerts you don&apos;t want. Nothing is deleted, and you can turn things back on any time.</p>
      <h2>Sections on the Kitchen page</h2>
      <ToggleForm action={saveFeaturesAction.bind(null, locationId)} name="show" items={[...KITCHEN_FEATURES]} on={KITCHEN_FEATURES.map((f) => f.key).filter((k) => !s.hidden.has(k))} submitLabel="Save sections" />
      <h2>Alerts</h2>
      <p className="small muted">Alerts show at the top of the Kitchen page when something needs attention. Temp check times are set on <Link href={`${base}/temps`}>Temp logs</Link> under Checks and times.</p>
      <ToggleForm action={saveAlertsAction.bind(null, locationId)} name="alert" items={[...ALERT_KINDS]} on={ALERT_KINDS.map((a) => a.key).filter((k) => !s.muted.has(k))} submitLabel="Save alerts" />
    </div>
  );
}
