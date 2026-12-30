/**
 * Plans and the rule for who can use the app. Pure, safe to import from client components.
 * This file is the source of truth for prices: the server creates matching Stripe prices from it.
 */

export type PlanKey = "monthly" | "annual" | "founder";

export interface Plan {
  key: PlanKey;
  name: string;
  /** Per location, in cents. */
  amountCents: number;
  interval: "month" | "year";
}

export const PLANS: Record<PlanKey, Plan> = {
  monthly: { key: "monthly", name: "Monthly", amountCents: 7900, interval: "month" },
  annual: { key: "annual", name: "Annual", amountCents: 79000, interval: "year" },
  founder: { key: "founder", name: "Founder", amountCents: 4900, interval: "month" },
};

export const TRIAL_DAYS = 14;
/** How many companies can hold the founder price. */
export const FOUNDER_LIMIT = 20;
/** Days a store keeps working after a payment fails, while Stripe retries the card. */
export const PAYMENT_GRACE_DAYS = 14;

export function isPlanKey(v: unknown): v is PlanKey {
  return typeof v === "string" && Object.hasOwn(PLANS, v);
}

export function planPrice(plan: Plan, locations = 1): string {
  const dollars = (plan.amountCents * locations) / 100;
  return `$${dollars.toLocaleString("en-US")}`;
}

export interface BillingState {
  exempt: boolean;
  /** Stripe subscription status, or null when there has never been one. */
  status: string | null;
  graceEndsAt: Date | null;
}

/** Trialing and paid accounts are open. A failed payment stays open through the grace period. */
export function hasActivePlan(b: BillingState | null, now = new Date()): boolean {
  if (!b) return false;
  if (b.exempt || b.status === "trialing" || b.status === "active") return true;
  return b.status === "past_due" && b.graceEndsAt !== null && now < b.graceEndsAt;
}

/** Subscriptions that still exist at Stripe, so a second one must not be started. */
export function isLiveSubscription(status: string | null): boolean {
  return status !== null && ["trialing", "active", "past_due", "unpaid", "paused"].includes(status);
}
