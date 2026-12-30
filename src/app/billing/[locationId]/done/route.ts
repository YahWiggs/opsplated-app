import { redirect } from "next/navigation";
import { getBilling, syncBilling } from "@/server/services/billing";
import { requireBillingCtx } from "@/server/session";
import { billingEnabled, getStripe } from "@/server/stripe";
import { hasActivePlan } from "@/domain/billing";

/** Back from Stripe: read the new status right away instead of waiting for the webhook. */
export async function GET(_req: Request, { params }: RouteContext<"/billing/[locationId]/done">) {
  const { locationId } = await params;
  const { ctx, db } = await requireBillingCtx(locationId);
  if (!billingEnabled()) redirect(`/l/${locationId}`);
  const before = await getBilling(db, ctx.organizationId);
  const wasOpen = hasActivePlan(before);
  let after = before;
  try {
    if (before?.stripeCustomerId) after = await syncBilling(db, getStripe(), before.stripeCustomerId);
  } catch (e) {
    console.error("[billing] sync after checkout failed; the webhook will catch up", e);
  }
  // A new plan opens the app. Coming back from Manage billing returns to the Billing page.
  redirect(!wasOpen && hasActivePlan(after) ? `/l/${locationId}` : `/billing/${locationId}`);
}
