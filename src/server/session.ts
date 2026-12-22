import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { viewOnlyReturn } from "@/domain/viewAs";
import { getSessionUser } from "./auth";
import { listAccessibleLocations, Permission, resolveLocationAccess, requireAnyPermission } from "./access";
import { AppError } from "./errors";
import { requireActivePlan } from "./services/billing";
import { currentView, isWriteRequest } from "./viewing";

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
 * a page that says so instead of an error. An account without a paid plan or trial goes to Billing.
 *
 * While an owner is viewing as someone else, `user` and `ctx` are that person's, `viewing` is set,
 * and any action is turned away before it runs.
 */
export async function requireLocationCtx(locationId: string, permission: Permission | Permission[] = "location:read") {
  const signedIn = await requireUser();
  const db = getDb();
  const viewing = await currentView(signedIn.id);
  if (viewing) {
    if (!viewing.locations.some((l) => l.id === locationId)) redirect("/app");
    if (await isWriteRequest()) {
      const h = await headers();
      redirect(viewOnlyReturn(h.get("referer"), h.get("x-forwarded-host") ?? h.get("host"), `/l/${locationId}`));
    }
  }
  const user = viewing ? viewing.user : { id: signedIn.id, name: signedIn.name, email: signedIn.email };
  try {
    const ctx = await resolveLocationAccess(db, user.id, locationId);
    await requireActivePlan(db, ctx.organizationId);
    requireAnyPermission(ctx, ...(Array.isArray(permission) ? permission : [permission]));
    return { user, ctx, db, viewing };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") redirect("/app");
    if (e instanceof AppError && e.code === "payment_required") redirect(`/billing/${locationId}`);
    if (e instanceof AppError && e.code === "forbidden") redirect(`/l/${locationId}/no-access`);
    throw e;
  }
}

/** Like requireLocationCtx, but also works while the account is locked. Only for the Billing pages. */
export async function requireBillingCtx(locationId: string) {
  const user = await requireUser();
  const db = getDb();
  try {
    return { user, ctx: await resolveLocationAccess(db, user.id, locationId), db };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") redirect("/app");
    throw e;
  }
}

export async function userLocations(userId: string) {
  return listAccessibleLocations(getDb(), userId);
}
