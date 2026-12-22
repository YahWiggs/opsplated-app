import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getDb } from "@/db/client";
import { getAuth } from "./auth";
import { Permission, requireLocation } from "./access";
import { AppError, isAppError } from "./errors";
import { requireActivePlan } from "./services/billing";
import { currentView, isWriteRequest } from "./viewing";

/** Wrap a route handler: authenticate, check location access, map errors to structured JSON. */
export async function withLocationApi<T>(locationId: string, permission: Permission, fn: (args: Awaited<ReturnType<typeof requireLocation>>) => Promise<T>) {
  try {
    const session = await getAuth().api.getSession({ headers: await headers() });
    if (!session) throw new AppError("unauthenticated", "Sign in again.");
    if ((session.user as { mustChangePassword?: boolean }).mustChangePassword) throw new AppError("forbidden", "Choose your own password first.");
    const viewing = await currentView(session.user.id);
    if (viewing) {
      if (await isWriteRequest()) throw new AppError("forbidden", `Nothing was saved. You're viewing as ${viewing.user.name}, which is look-only.`);
      if (!viewing.locations.some((l) => l.id === locationId)) throw new AppError("not_found", "Location not found.");
    }
    const ctx = await requireLocation(getDb(), viewing?.user.id ?? session.user.id, locationId, permission);
    await requireActivePlan(getDb(), ctx.organizationId);
    const result = await fn(ctx);
    return result instanceof Response ? result : NextResponse.json(result);
  } catch (e) {
    if (isAppError(e)) return NextResponse.json(e.toJSON(), { status: e.status });
    console.error(e);
    return NextResponse.json({ error: { code: "internal", message: "Something went wrong on our side. Try again in a minute." } }, { status: 500 });
  }
}

export async function readUpload(req: Request, maxBytes: number) {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes + 64 * 1024) throw new AppError("too_large", "The file is larger than 15 MB.");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("bad_request", "Attach a file.");
  if (file.size > maxBytes) throw new AppError("too_large", "The file is larger than 15 MB.");
  return { file, form, bytes: new Uint8Array(await file.arrayBuffer()) };
}
