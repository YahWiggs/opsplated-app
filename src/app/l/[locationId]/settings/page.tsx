import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { locations } from "@/db/schema";
import { requireLocationCtx } from "@/server/session";
import { can } from "@/server/access";
import { emailEnabled } from "@/server/email";
import { alertRecipients } from "@/server/services/onboarding";
import { getKitchenSettings, locationToday } from "@/server/services/ops";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Settings" };

export default async function Settings({ params }: PageProps<"/l/[locationId]/settings">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "settings:manage");
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  // Prep and alerts belong to running the kitchen, which someone with only Settings access may not have.
  const kitchen = can(ctx, "ops:manage")
    ? { cushionPct: (await getKitchenSettings(db, ctx)).prep.cushionPct, people: await alertRecipients(db, ctx), emailOn: emailEnabled() }
    : null;
  const { today } = await locationToday(db, ctx);
  return (
    <div className="stack">
      <h1>Settings</h1>
      <SettingsForm locationId={locationId} loc={loc} kitchen={kitchen} today={today} />
    </div>
  );
}
