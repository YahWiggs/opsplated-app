import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { requireUser, userLocations } from "@/server/session";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listTemplates } from "@/server/services/franchiseTemplates";
import { OnboardingForm } from "./OnboardingForm";

// Adding a franchise recipe set can take a while on a cold database.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Set up your restaurant" };

export default async function Onboarding() {
  const user = await requireUser();
  if ((await userLocations(user.id)).length) redirect("/app");
  const sets = (await listTemplates(getDb())).filter((t) => t.recipeCount > 0).map((t) => ({ key: t.key, name: t.name }));
  return (
    <main className="auth">
      <div className="card" style={{ width: "min(560px, 100%)" }}>
        <Logo />
        <h1>Set up your restaurant</h1>
        <p className="muted">You can change any of this later in Settings.</p>
        <OnboardingForm franchiseSets={sets} />
      </div>
    </main>
  );
}
