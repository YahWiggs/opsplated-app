import { timingSafeEqual } from "node:crypto";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import type Stripe from "stripe";
import type { Db, DbOrTx } from "@/db/client";
import { locations, organizationBilling, organizations } from "@/db/schema";
import { FOUNDER_LIMIT, hasActivePlan, isLiveSubscription, isPlanKey, PAYMENT_GRACE_DAYS, PlanKey, PLANS, TRIAL_DAYS } from "@/domain/billing";
import type { LocationContext } from "../access";
import { AppError } from "../errors";
import { billingEnabled, isLiveKey } from "../stripe";

export type BillingRow = typeof organizationBilling.$inferSelect;

const PRODUCT_ID = "opsplated_app";
/** Stripe's tax category "Software as a service (SaaS) - business use". Managed Payments needs one. */
const TAX_CODE = "txcd_10103001";
const DAY = 24 * 60 * 60 * 1000;

/** Stripe details from the other mode (test or live) don't exist for the current key, so drop them. */
function forCurrentMode(row: BillingRow): BillingRow {
  if (row.livemode === isLiveKey()) return row;
  return {
    ...row, livemode: isLiveKey(), stripeCustomerId: null, stripeSubscriptionId: null, status: null, plan: null, quantity: null,
    trialEndsAt: null, currentPeriodEnd: null, graceEndsAt: null, cancelAt: null,
  };
}

export async function getBilling(db: DbOrTx, organizationId: string): Promise<BillingRow | null> {
  const [row] = await db.select().from(organizationBilling).where(eq(organizationBilling.organizationId, organizationId));
  return row ? forCurrentMode(row) : null;
}

/** Throws 402 unless the company is on a trial, paid up, or exempt. Checked on every page, action and API call. */
export async function requireActivePlan(db: DbOrTx, organizationId: string): Promise<void> {
  if (!billingEnabled()) return;
  if (!hasActivePlan(await getBilling(db, organizationId))) {
    throw new AppError("payment_required", "This account doesn't have an active plan. The owner can start one on the Billing page.");
  }
}

function requireOwner(ctx: LocationContext) {
  if (ctx.role !== "owner") throw new AppError("forbidden", "Only the owner can manage billing.");
}

export async function countLocations(db: DbOrTx, organizationId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(locations).where(and(eq(locations.organizationId, organizationId), isNull(locations.deletedAt)));
  return r.n;
}

function founderCodeMatches(given: string): boolean {
  const code = Buffer.from((process.env.FOUNDER_CODE ?? "").trim().toUpperCase());
  const got = Buffer.from(given.trim().toUpperCase());
  return code.length > 0 && code.length === got.length && timingSafeEqual(code, got);
}

/** Find the Stripe price for a plan, creating the product and price the first time or after a price change here. */
export async function ensurePrice(stripe: Stripe, plan: PlanKey): Promise<string> {
  const p = PLANS[plan];
  const lookupKey = `opsplated_${plan}`;
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  if (data[0]?.unit_amount === p.amountCents) return data[0].id;
  try {
    await stripe.products.retrieve(PRODUCT_ID);
  } catch (e) {
    if ((e as { code?: string }).code !== "resource_missing") throw e;
    await stripe.products.create({ id: PRODUCT_ID, name: "OpsPlated app", tax_code: TAX_CODE }, { idempotencyKey: `product-${PRODUCT_ID}` });
  }
  const price = await stripe.prices.create(
    {
      product: PRODUCT_ID,
      currency: "usd",
      unit_amount: p.amountCents,
      tax_behavior: "exclusive",
      recurring: { interval: p.interval },
      lookup_key: lookupKey,
      transfer_lookup_key: true,
      nickname: `${p.name}, per location`,
      metadata: { plan },
    },
    { idempotencyKey: `price-${plan}-${p.amountCents}` },
  );
  return price.id;
}

async function ensurePortalConfiguration(stripe: Stripe): Promise<string> {
  const prices = [await ensurePrice(stripe, "monthly"), await ensurePrice(stripe, "annual")];
  // Bump the prefix when the settings below change, so Stripe gets a new configuration.
  const version = `v2:${prices.join(",")}`;
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const found = data.find((c) => c.metadata?.opsplated_prices === version);
  if (found) return found.id;
  const created = await stripe.billingPortal.configurations.create({
    business_profile: { headline: "OpsPlated billing" },
    features: {
      customer_update: { enabled: true, allowed_updates: ["email", "address", "name", "phone"] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end" },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "create_prorations",
        // Stripe's default ends the trial and charges the card as soon as someone picks another plan.
        trial_update_behavior: "continue_trial",
        products: [{ product: PRODUCT_ID, prices }],
      },
    },
    metadata: { opsplated_prices: version },
  });
  return created.id;
}

/** Create the company's Stripe customer once. The row lock stops two clicks from creating two. */
async function ensureCustomer(db: Db, stripe: Stripe, organizationId: string, email: string): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.insert(organizationBilling).values({ organizationId, livemode: isLiveKey() }).onConflictDoNothing();
    const [raw] = await tx.select().from(organizationBilling).where(eq(organizationBilling.organizationId, organizationId)).for("update");
    const row = forCurrentMode(raw);
    if (row.stripeCustomerId) return row.stripeCustomerId;
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, organizationId));
    const customer = await stripe.customers.create({ name: org.name, email, metadata: { organization_id: organizationId } });
    await tx
      .update(organizationBilling)
      .set({ ...row, stripeCustomerId: customer.id, updatedAt: new Date() })
      .where(eq(organizationBilling.organizationId, organizationId));
    return customer.id;
  });
}

/**
 * Copy the company's subscription from Stripe. Always reads the current state instead of trusting
 * an event's payload, so repeated or out-of-order webhooks can't leave an old status behind.
 */
export async function syncBilling(db: Db, stripe: Stripe, customerId: string): Promise<BillingRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(organizationBilling).where(eq(organizationBilling.stripeCustomerId, customerId)).for("update");
    if (!row) return null;
    const { data } = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 });
    const newest = [...data].sort((a, b) => b.created - a.created);
    const sub = newest.find((s) => isLiveSubscription(s.status)) ?? newest[0];
    if (!sub) return row;
    const item = sub.items.data[0];
    const date = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);
    const lookup = item?.price.lookup_key?.replace(/^opsplated_/, "");
    const plan = item?.price.metadata.plan ?? lookup;
    const [saved] = await tx
      .update(organizationBilling)
      .set({
        stripeSubscriptionId: sub.id,
        status: sub.status,
        plan: isPlanKey(plan) ? plan : null,
        quantity: item?.quantity ?? null,
        trialEndsAt: date(sub.trial_end),
        currentPeriodEnd: date(item?.current_period_end),
        // The unpaid invoice was due when the current period started.
        graceEndsAt: sub.status === "past_due" && item ? new Date(item.current_period_start * 1000 + PAYMENT_GRACE_DAYS * DAY) : null,
        cancelAt: date(sub.cancel_at) ?? (sub.cancel_at_period_end ? date(item?.current_period_end) : null),
        updatedAt: new Date(),
      })
      .where(eq(organizationBilling.organizationId, row.organizationId))
      .returning();
    return saved;
  });
}

export async function founderSpotsLeft(db: DbOrTx): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(organizationBilling)
    .where(
      and(
        eq(organizationBilling.plan, "founder"),
        eq(organizationBilling.livemode, isLiveKey()),
        inArray(organizationBilling.status, ["trialing", "active", "past_due"]),
      ),
    );
  return Math.max(0, FOUNDER_LIMIT - r.n);
}

/** Start Stripe Checkout and return its URL. The first subscription gets the free trial; coming back later doesn't. */
export async function startCheckout(
  db: Db,
  stripe: Stripe,
  ctx: LocationContext,
  input: { plan: "monthly" | "annual"; founderCode?: string; email: string; origin: string },
): Promise<string> {
  requireOwner(ctx);
  const existing = await getBilling(db, ctx.organizationId);
  if (existing?.exempt) throw new AppError("conflict", "This account is free. There is nothing to pay.");

  let plan: PlanKey = input.plan;
  if (input.founderCode?.trim()) {
    if (!founderCodeMatches(input.founderCode)) throw new AppError("bad_request", "That founder code isn't right. Check it, or leave it blank.");
    if ((await founderSpotsLeft(db)) === 0) throw new AppError("conflict", "All founder spots are taken. Leave the code blank to use a regular plan.");
    plan = "founder";
  }

  const customer = await ensureCustomer(db, stripe, ctx.organizationId, input.email);
  const synced = await syncBilling(db, stripe, customer);
  if (isLiveSubscription(synced?.status ?? null)) throw new AppError("conflict", "This account already has a plan. Use Manage billing to change it.");
  // Only one checkout can be open at a time, so nobody ends up paying for two subscriptions.
  const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
  for (const s of open.data) await stripe.checkout.sessions.expire(s.id);

  const billingUrl = `${input.origin}/billing/${ctx.locationId}`;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    // Stripe is the merchant of record: it adds, files and pays sales tax, and handles disputes.
    managed_payments: { enabled: true },
    customer,
    client_reference_id: ctx.organizationId,
    line_items: [{ price: await ensurePrice(stripe, plan), quantity: await countLocations(db, ctx.organizationId) }],
    subscription_data: {
      metadata: { organization_id: ctx.organizationId },
      ...(synced?.stripeSubscriptionId ? {} : { trial_period_days: TRIAL_DAYS }),
    },
    success_url: `${billingUrl}/done`,
    cancel_url: billingUrl,
  });
  if (!session.url) throw new Error("Stripe returned no checkout URL");
  return session.url;
}

/** Stripe's hosted page for changing cards, switching plan, receipts and cancelling. */
export async function openPortal(db: Db, stripe: Stripe, ctx: LocationContext, origin: string): Promise<string> {
  requireOwner(ctx);
  const billing = await getBilling(db, ctx.organizationId);
  if (!billing?.stripeCustomerId) throw new AppError("invalid_state", "There is no plan to manage yet.");
  const session = await stripe.billingPortal.sessions.create({
    customer: billing.stripeCustomerId,
    configuration: await ensurePortalConfiguration(stripe),
    return_url: `${origin}/billing/${ctx.locationId}/done`,
  });
  return session.url;
}

/** Apply a verified webhook event. */
export async function handleStripeEvent(db: Db, stripe: Stripe, event: Stripe.Event): Promise<void> {
  const watched = event.type === "checkout.session.completed" || event.type.startsWith("customer.subscription.");
  if (!watched) return;
  const { customer } = event.data.object as { customer?: string | { id: string } | null };
  const id = typeof customer === "string" ? customer : customer?.id;
  if (id) await syncBilling(db, stripe, id);
}
