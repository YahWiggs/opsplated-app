import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { PLANS, planPrice, TRIAL_DAYS } from "@/domain/billing";
import { billingEnabled } from "@/server/stripe";
import { AuthForm } from "../AuthForm";

export const metadata: Metadata = { title: "Create account" };

// The price note depends on the server's billing setup, so read it on each request.
export const dynamic = "force-dynamic";

export default function SignUp() {
  return (
    <main className="auth">
      <div className="card">
        <Logo />
        <h1>Run your restaurant. Not your spreadsheets.</h1>
        <p className="muted">Create your account, then set up your first location.{billingEnabled() && ` Free for ${TRIAL_DAYS} days, then ${planPrice(PLANS.monthly)} a month per location, plus tax where it applies.`}</p>
        <AuthForm mode="sign-up" />
      </div>
    </main>
  );
}
