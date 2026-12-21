import { redirect } from "next/navigation";

/** The schedule moved to its own section. Old links and bookmarks land there. */
export default async function OldSchedule({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/schedule">) {
  const { locationId } = await params;
  const sp = await searchParams;
  redirect(`/l/${locationId}/schedule${typeof sp.week === "string" ? `?week=${encodeURIComponent(sp.week)}` : ""}`);
}
