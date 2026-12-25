import "server-only";
import { cookies, headers } from "next/headers";
import { getDb } from "@/db/client";
import { VIEW_AS_COOKIE, VIEW_AS_WRITE_HEADER, viewAsTarget } from "@/domain/viewAs";
import { resolveViewAs, ViewAs } from "./services/viewAs";

/** Who the signed-in owner is viewing the app as, or null. Checked against the database every time. */
export async function currentView(viewerId: string): Promise<ViewAs | null> {
  const target = viewAsTarget((await cookies()).get(VIEW_AS_COOKIE)?.value, viewerId);
  return target ? resolveViewAs(getDb(), viewerId, target) : null;
}

/** True for server actions, form posts and uploads: everything a view must not do. */
export async function isWriteRequest(): Promise<boolean> {
  const h = await headers();
  return h.has("next-action") || h.get(VIEW_AS_WRITE_HEADER) === "1";
}
