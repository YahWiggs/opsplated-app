import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { requireUser, userLocations } from "@/server/session";
import { redirect } from "next/navigation";
import { OnboardingForm } from "./OnboardingForm";

export const metadata: Metadata = { title: "Set up your restaurant" };

export default async function Onboarding() {
  const user = await requireUser();
  if ((await userLocations(user.id)).length) redirect("/app");
  return (
    <main className="auth">
      <div className="card" style={{ width: "min(560px, 100%)" }}>
        <Logo />
        <h1>Set up your restaurant</h1>
        <p className="muted">You can change any of this later in Settings.</p>
        <OnboardingForm />
      </div>
    </main>
  );
}
