import Stripe from "stripe";

let client: Stripe | undefined;

/** Billing is on once a Stripe key is set. Without one, nobody is asked to pay. */
export function billingEnabled(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function isLiveKey(): boolean {
  return /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? "");
}

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  if (!client) {
    // STRIPE_API_BASE points tests at a local stand-in. Never set it on a deployment.
    const base = process.env.STRIPE_API_BASE ? new URL(process.env.STRIPE_API_BASE) : null;
    client = new Stripe(key, {
      appInfo: { name: "OpsPlated" },
      ...(base ? { host: base.hostname, port: base.port, protocol: base.protocol === "http:" ? ("http" as const) : ("https" as const) } : {}),
    });
  }
  return client;
}
