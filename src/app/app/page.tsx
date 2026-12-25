import { redirect } from "next/navigation";
import { requireUser, userLocations } from "@/server/session";
import { currentView } from "@/server/viewing";

export default async function AppEntry() {
  const user = await requireUser();
  const locs = (await currentView(user.id))?.locations ?? (await userLocations(user.id));
  redirect(locs.length ? `/l/${locs[0].id}` : "/onboarding");
}
