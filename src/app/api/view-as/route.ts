import { cookies } from "next/headers";
import { getDb } from "@/db/client";
import { VIEW_AS_COOKIE, VIEW_AS_MAX_AGE, viewAsCookie } from "@/domain/viewAs";
import { audit, resolveLocationAccess } from "@/server/access";
import { getSessionUser } from "@/server/auth";
import { resolveViewAs } from "@/server/services/viewAs";

const UUID = /^[0-9a-f-]{36}$/i;
const go = (path: string) => new Response(null, { status: 303, headers: { location: path } });

/**
 * Start or stop "View as employee". A plain form post instead of a server action, so the browser
 * loads a fresh page and drops anything it had cached for the other login.
 */
export async function POST(req: Request) {
  const viewer = await getSessionUser();
  if (!viewer) return go("/sign-in");
  const form = await req.formData();
  const asked = String(form.get("locationId") ?? "");
  const targetId = String(form.get("userId") ?? "");
  const jar = await cookies();

  if (form.get("intent") !== "start") {
    jar.delete(VIEW_AS_COOKIE);
    return go(UUID.test(asked) ? `/l/${asked}/team/${encodeURIComponent(targetId)}` : "/app");
  }

  const db = getDb();
  const view = await resolveViewAs(db, viewer.id, targetId);
  if (!view) return go("/app");
  const loc = view.locations.find((l) => l.id === asked) ?? view.locations[0];
  await audit(db, await resolveLocationAccess(db, viewer.id, loc.id), "team.view_as_started", "user", view.user.id);
  jar.set(VIEW_AS_COOKIE, viewAsCookie(viewer.id, view.user.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: VIEW_AS_MAX_AGE,
  });
  return go(`/l/${loc.id}`);
}
