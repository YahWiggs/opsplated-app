import "server-only";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSessionUser } from "./auth";
import { listAccessibleLocations, Permission, resolveLocationAccess, requireAnyPermission } from "./access";
import { AppError } from "./errors";

/** Signed-in user. Anyone still on a temporary password is sent to choose their own first. */
export async function requireUser(opts: { allowTemporaryPassword?: boolean } = {}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");
  if (!opts.allowTemporaryPassword && (user as { mustChangePassword?: boolean }).mustChangePassword) redirect("/account/new-password");
  return user;
}

/**
 * Resolve the signed-in user's access to a location; 404s for anything they cannot see.
 * Pass several permissions to allow any one of them. A login without the permission is sent to
 * a page that says so instead of an error.
 */
export async function requireLocationCtx(locationId: string, permission: Permission | Permission[] = "location:read") {
  const user = await requireUser();
  const db = getDb();
  try {
    const ctx = await resolveLocationAccess(db, user.id, locationId);
    requireAnyPermission(ctx, ...(Array.isArray(permission) ? permission : [permission]));
    return { user, ctx, db };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") redirect("/app");
    if (e instanceof AppError && e.code === "forbidden") redirect(`/l/${locationId}/no-access`);
    throw e;
  }
}

export async function userLocations(userId: string) {
  return listAccessibleLocations(getDb(), userId);
}
