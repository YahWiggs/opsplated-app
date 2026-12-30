import { boolean, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./app";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** One row per company: a copy of its Stripe subscription. Stripe stays the source of truth. */
export const organizationBilling = pgTable("organization_billing", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organizations.id),
  /** Free for good, never asked to subscribe (the owner's own store). */
  exempt: boolean("exempt").notNull().default(false),
  /** Whether the Stripe ids below belong to live mode. Test-mode subscriptions never count in live mode. */
  livemode: boolean("livemode").notNull().default(false),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeSubscriptionId: text("stripe_subscription_id").unique(),
  status: text("status"),
  plan: text("plan"),
  quantity: integer("quantity"),
  trialEndsAt: ts("trial_ends_at"),
  currentPeriodEnd: ts("current_period_end"),
  /** Set while a payment is failing: the app locks after this. */
  graceEndsAt: ts("grace_ends_at"),
  /** Set when the customer has cancelled and the plan runs out on this date. */
  cancelAt: ts("cancel_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
