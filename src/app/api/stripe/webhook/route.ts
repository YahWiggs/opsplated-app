import type Stripe from "stripe";
import { getDb } from "@/db/client";
import { handleStripeEvent } from "@/server/services/billing";
import { billingEnabled, getStripe } from "@/server/stripe";

/** Stripe calls this when a subscription changes. A non-2xx answer makes Stripe retry later. */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!billingEnabled() || !secret) return new Response("Billing is not set up", { status: 503 });
  const stripe = getStripe();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(await req.text(), req.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }
  await handleStripeEvent(getDb(), stripe, event);
  return Response.json({ received: true });
}
