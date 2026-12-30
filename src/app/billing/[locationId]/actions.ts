"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAppError } from "@/server/errors";
import { openPortal, startCheckout } from "@/server/services/billing";
import { requireBillingCtx } from "@/server/session";
import { getStripe } from "@/server/stripe";

/** Come back to the same address the owner is signed in on (the app answers on more than one). */
async function currentOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  return `${proto}://${host}`;
}

async function goTo(url: () => Promise<string>): Promise<string | null> {
  let to: string;
  try {
    to = await url();
  } catch (e) {
    if (isAppError(e)) return e.message;
    console.error("[billing]", e);
    return "We couldn't reach the payment page. Try again in a minute.";
  }
  redirect(to);
}

export async function startCheckoutAction(locationId: string, _prev: string | null, form: FormData): Promise<string | null> {
  const { user, ctx, db } = await requireBillingCtx(locationId);
  const origin = await currentOrigin();
  return goTo(() =>
    startCheckout(db, getStripe(), ctx, {
      plan: form.get("plan") === "annual" ? "annual" : "monthly",
      founderCode: String(form.get("founderCode") ?? ""),
      email: user.email,
      origin,
    }),
  );
}

export async function openPortalAction(locationId: string): Promise<string | null> {
  const { ctx, db } = await requireBillingCtx(locationId);
  const origin = await currentOrigin();
  return goTo(() => openPortal(db, getStripe(), ctx, origin));
}
