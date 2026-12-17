import "server-only";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSessionUser } from "./auth";
import { listAccessibleLocations, Permission, resolveLocationAccess, requirePermission } from "./access";
import { AppError } from "./errors";

export async function requireUser() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");
  return user;
}

/** Resolve the signed-in user's access to a location; 404s for anything they cannot see. */
export async function requireLocationCtx(locationId: string, permission: Permission = "location:read") {
  const user = await requireUser();
  const db = getDb();
  try {
    const ctx = await resolveLocationAccess(db, user.id, locationId);
    requirePermission(ctx, permission);
    return { user, ctx, db };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") redirect("/app");
    throw e;
  }
}

export async function userLocations(userId: string) {
  return listAccessibleLocations(getDb(), userId);
}
