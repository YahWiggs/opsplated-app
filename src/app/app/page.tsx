import { redirect } from "next/navigation";
import { requireUser, userLocations } from "@/server/session";

export default async function AppEntry() {
  const user = await requireUser();
  const locs = await userLocations(user.id);
  redirect(locs.length ? `/l/${locs[0].id}` : "/onboarding");
}
