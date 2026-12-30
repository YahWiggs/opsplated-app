import { redirect } from "next/navigation";

/** Employee requests moved to the Schedule section. */
export default async function OldRequests({ params }: PageProps<"/l/[locationId]/kitchen/requests">) {
  const { locationId } = await params;
  redirect(`/l/${locationId}/schedule/requests`);
}
