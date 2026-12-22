import Link from "next/link";
import { AppNav } from "@/components/AppNav";
import { navAccess } from "@/server/navAccess";
import { getBilling } from "@/server/services/billing";
import { billingEnabled } from "@/server/stripe";
import { requireLocationCtx, userLocations } from "@/server/session";

export default async function LocationLayout({ children, params }: LayoutProps<"/l/[locationId]">) {
  const { locationId } = await params;
  const { user, ctx, db } = await requireLocationCtx(locationId);
  const locations = await userLocations(user.id);
  const owner = ctx.role === "owner" && billingEnabled();
  const paymentFailed = owner && (await getBilling(db, ctx.organizationId))?.status === "past_due";
  return (
    <div className="shell">
      <AppNav locationId={locationId} locations={locations.map((l) => ({ id: l.id, name: l.name }))} access={navAccess(ctx)} billing={owner} />
      <main className="main">
        {paymentFailed && (
          <p className="notice bad" role="alert" style={{ marginBottom: 16 }}>
            Your last payment didn&apos;t go through. <Link href={`/billing/${locationId}`}>Update your card</Link> to keep your account open.
          </p>
        )}
        {children}
      </main>
    </div>
  );
}
