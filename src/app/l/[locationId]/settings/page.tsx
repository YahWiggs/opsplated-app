import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { locations } from "@/db/schema";
import { requireLocationCtx } from "@/server/session";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Settings" };

export default async function Settings({ params }: PageProps<"/l/[locationId]/settings">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "settings:manage");
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  return (
    <div className="stack">
      <h1>Settings</h1>
      <SettingsForm locationId={locationId} loc={loc} />
    </div>
  );
}
