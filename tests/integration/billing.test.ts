import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { locations, organizationBilling } from "@/db/schema";
import { FOUNDER_LIMIT } from "@/domain/billing";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { getBilling, handleStripeEvent, openPortal, requireActivePlan, startCheckout } from "@/server/services/billing";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { getStripe } from "@/server/stripe";
import { startFakeStripe } from "./fakeStripe";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let fake: Awaited<ReturnType<typeof startFakeStripe>>;
let ctx: LocationContext;

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
}

async function newStore() {
  const userId = await createUser(db, "Owner");
  const { location } = await createOrganizationWithLocation(db, userId, { organizationName: "Synthetic Deli Co", locationName: "Main St", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00" });
  return resolveLocationAccess(db, userId, location.id);
}

const checkout = (c: LocationContext, extra: { plan?: "monthly" | "annual"; founderCode?: string } = {}) =>
  startCheckout(db, getStripe(), c, { plan: "monthly", email: "owner@example.test", origin: "https://app.test", ...extra });
const access = (c: LocationContext) => code(requireActivePlan(db, c.organizationId));
const lastSession = () => fake.sessions[fake.sessions.length - 1] as unknown as { id: string; status: string; params: { line_items: Record<string, { price: string; quantity: string }>; subscription_data: { trial_period_days?: string } } };
const priceOf = (s: ReturnType<typeof lastSession>) => fake.prices.find((p) => p.id === s.params.line_items["0"].price)!;
/** Stripe tells us something changed. Only the customer id in the event matters. */
const notify = (sub: Record<string, unknown>) =>
  handleStripeEvent(db, getStripe(), { type: "customer.subscription.updated", data: { object: { customer: sub.customer, status: "stale" } } } as unknown as Stripe.Event);

async function subscribed() {
  const c = await newStore();
  await checkout(c);
  const { sub } = fake.complete(lastSession().id);
  await notify(sub);
  return { c, sub };
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  fake = await startFakeStripe();
  vi.stubEnv("STRIPE_API_BASE", fake.base);
});
beforeEach(async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
  vi.stubEnv("FOUNDER_CODE", "FIRST20");
  ctx = await newStore();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await fake.close();
  await close();
});

describe("who can use the app", () => {
  it("leaves everyone in while billing is off", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect(await access(ctx)).toBe("ok");
  });

  it("locks a new account until its trial starts, and never locks an exempt one", async () => {
    expect(await access(ctx)).toBe("payment_required");
    const { c } = await subscribed();
    expect(await access(c)).toBe("ok");
    await db.insert(organizationBilling).values({ organizationId: ctx.organizationId, exempt: true });
    expect(await access(ctx)).toBe("ok");
    expect(await code(checkout(ctx))).toBe("conflict");
  });

  it("keeps access for 14 days after a failed payment, then locks, then reopens when paid", async () => {
    const { c, sub } = await subscribed();
    const item = (sub.items as { data: { current_period_start: number }[] }).data[0];
    const daysAgo = (n: number) => Math.floor(Date.now() / 1000) - n * 86400;
    sub.status = "past_due";
    item.current_period_start = daysAgo(13);
    await notify(sub);
    expect(await access(c)).toBe("ok");
    item.current_period_start = daysAgo(15);
    await notify(sub);
    expect(await access(c)).toBe("payment_required");
    sub.status = "active";
    await notify(sub);
    expect(await access(c)).toBe("ok");
  });

  it("does not count a test-mode subscription once live keys are in", async () => {
    const { c } = await subscribed();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_synthetic");
    expect(await access(c)).toBe("payment_required");
    await checkout(c);
    expect(lastSession().params.subscription_data.trial_period_days).toBe("14");
    expect(fake.customers.length).toBeGreaterThan(1);
  });
});

describe("checkout", () => {
  it("charges per location with a 14-day trial, at $79 a month or $790 a year", async () => {
    await db.insert(locations).values({ organizationId: ctx.organizationId, name: "Elm St" });
    await checkout(ctx);
    expect(lastSession().params.line_items["0"].quantity).toBe("2");
    expect(lastSession().params.subscription_data.trial_period_days).toBe("14");
    expect(priceOf(lastSession())).toMatchObject({ unit_amount: 7900, recurring: { interval: "month" } });
    expect(priceOf(lastSession()).tax_behavior).toBe("exclusive");
    expect(lastSession().params).toMatchObject({ managed_payments: { enabled: "true" } });
    expect(fake.products.get("opsplated_app")?.tax_code).toBe("txcd_10103001");
    const first = lastSession();
    await checkout(ctx, { plan: "annual" });
    expect(priceOf(lastSession())).toMatchObject({ unit_amount: 79000, recurring: { interval: "year" } });
    expect(first.status).toBe("expired");
  });

  it("refuses a second subscription, even before the webhook has arrived", async () => {
    await checkout(ctx);
    fake.complete(lastSession().id);
    expect(await code(checkout(ctx))).toBe("conflict");
    expect(await access(ctx)).toBe("ok");
  });

  it("locks after cancellation and gives no second free trial", async () => {
    const { c, sub } = await subscribed();
    sub.cancel_at_period_end = true;
    await notify(sub);
    expect((await getBilling(db, c.organizationId))?.cancelAt).toBeInstanceOf(Date);
    expect(await access(c)).toBe("ok");
    sub.status = "canceled";
    await notify(sub);
    expect(await access(c)).toBe("payment_required");
    await checkout(c);
    expect(lastSession().params.subscription_data.trial_period_days).toBeUndefined();
    const again = fake.complete(lastSession().id).sub;
    await notify(again);
    await notify(sub); // a late event about the old subscription
    expect(await getBilling(db, c.organizationId)).toMatchObject({ status: "active", stripeSubscriptionId: again.id });
  });

  it("gives the founder price only with the code, and only while spots are left", async () => {
    expect(await code(checkout(ctx, { founderCode: "nope" }))).toBe("bad_request");
    await checkout(ctx, { founderCode: " first20 " });
    expect(priceOf(lastSession())).toMatchObject({ unit_amount: 4900, recurring: { interval: "month" } });
    await notify(fake.complete(lastSession().id).sub);
    expect((await getBilling(db, ctx.organizationId))?.plan).toBe("founder");
    for (let i = 1; i < FOUNDER_LIMIT; i++) {
      const s = await newStore();
      await db.insert(organizationBilling).values({ organizationId: s.organizationId, plan: "founder", status: "active" });
    }
    expect(await code(checkout(await newStore(), { founderCode: "FIRST20" }))).toBe("conflict");
  });

  it("lets only the owner start a plan or open the billing portal", async () => {
    const { c } = await subscribed();
    const manager = { ...c, role: "manager" as const };
    expect(await code(checkout(manager))).toBe("forbidden");
    expect(await code(openPortal(db, getStripe(), manager, "https://app.test"))).toBe("forbidden");
    expect(await openPortal(db, getStripe(), c, "https://app.test")).toBe(`https://app.test/billing/${c.locationId}/done`);
    await openPortal(db, getStripe(), c, "https://app.test");
    expect(fake.portals).toHaveLength(1);
    // Switching plans during the trial must not charge the card early.
    expect(fake.portals[0].features).toMatchObject({ subscription_update: { trial_update_behavior: "continue_trial" } });
  });
});

it("ignores events for customers it doesn't know", async () => {
  await notify({ customer: "cus_unknown" });
  const rows = await db.select().from(organizationBilling).where(eq(organizationBilling.stripeCustomerId, "cus_unknown"));
  expect(rows).toHaveLength(0);
});
