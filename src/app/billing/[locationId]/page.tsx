import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Logo } from "@/components/Logo";
import { hasActivePlan, isLiveSubscription, isPlanKey, PLANS, planPrice, TRIAL_DAYS } from "@/domain/billing";
import { BillingRow, countLocations, founderSpotsLeft, getBilling } from "@/server/services/billing";
import { requireBillingCtx } from "@/server/session";
import { billingEnabled } from "@/server/stripe";
import { ManageButton, SubscribeForm } from "./BillingForms";

export const metadata: Metadata = { title: "Billing" };

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });

function statusLine(b: BillingRow): string {
  if (b.cancelAt) return `Your plan is cancelled. You can keep using OpsPlated until ${day(b.cancelAt)}.`;
  if (b.status === "trialing" && b.trialEndsAt) return `You're on a free trial. Your first payment is on ${day(b.trialEndsAt)}.`;
  if (b.status === "active" && b.currentPeriodEnd) return `Your plan is active and renews on ${day(b.currentPeriodEnd)}.`;
  if (b.status === "past_due" && b.graceEndsAt && hasActivePlan(b)) return `Your last payment didn't go through. Update your card by ${day(b.graceEndsAt)} to keep your account open.`;
  return "Your last payment didn't go through, so your account is locked. Update your card to open it again. Your data is safe.";
}

export default async function Billing({ params }: PageProps<"/billing/[locationId]">) {
  const { locationId } = await params;
  const { ctx, db } = await requireBillingCtx(locationId);
  if (!billingEnabled()) redirect(`/l/${locationId}`);
  const billing = await getBilling(db, ctx.organizationId);
  const open = hasActivePlan(billing);

  let title = "Billing";
  let body: React.ReactNode;
  if (ctx.role !== "owner") {
    if (open) redirect(`/l/${locationId}`);
    title = "This account is paused";
    body = <p>Ask the owner to sign in and restart the plan. Nothing has been deleted.</p>;
  } else if (billing?.exempt) {
    body = <p>This account is free. There is nothing to pay.</p>;
  } else if (billing && isLiveSubscription(billing.status)) {
    const plan = isPlanKey(billing.plan) ? PLANS[billing.plan] : null;
    body = (
      <>
        {plan && <p><b>{plan.name} plan:</b> {planPrice(plan, billing.quantity ?? 1)} a {plan.interval}{(billing.quantity ?? 1) > 1 && ` for ${billing.quantity} locations`}</p>}
        <p className={`notice ${billing.status === "past_due" || !open ? "bad" : billing.cancelAt ? "warn" : "ok"}`}>{statusLine(billing)}</p>
        <ManageButton locationId={locationId} />
      </>
    );
  } else {
    const trial = !billing?.stripeSubscriptionId;
    title = trial ? `Try OpsPlated free for ${TRIAL_DAYS} days` : "Restart your plan";
    body = (
      <>
        <p className="muted">{trial ? "Every feature, with logins for your whole team." : "Your plan has ended. Your data is still here, and opens again as soon as you subscribe."}</p>
        <SubscribeForm
          locationId={locationId}
          locations={await countLocations(db, ctx.organizationId)}
          trial={trial}
          founderOpen={Boolean(process.env.FOUNDER_CODE) && (await founderSpotsLeft(db)) > 0}
        />
      </>
    );
  }
  return (
    <main className="auth">
      <div className="card" style={{ width: "min(520px, 100%)" }}>
        <Logo />
        <h1>{title}</h1>
        {body}
        <p className="small">{open ? <Link href={`/l/${locationId}`}>← Back to the app</Link> : <Link href="/account">Account and security</Link>}</p>
      </div>
    </main>
  );
}
