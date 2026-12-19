import { AppNav } from "@/components/AppNav";
import { can } from "@/server/access";
import { requireLocationCtx, userLocations } from "@/server/session";

export default async function LocationLayout({ children, params }: LayoutProps<"/l/[locationId]">) {
  const { locationId } = await params;
  const { user, ctx } = await requireLocationCtx(locationId);
  const locations = await userLocations(user.id);
  return (
    <div className="shell">
      <AppNav locationId={locationId} locations={locations.map((l) => ({ id: l.id, name: l.name }))} canManage={can(ctx.role, "settings:manage")} canSeeLabor={can(ctx.role, "labor:read")} />
      <main className="main">{children}</main>
    </div>
  );
}
