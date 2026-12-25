import "server-only";
import { refresh } from "next/cache";
import { isAppError } from "@/server/errors";
import { requireLocationCtx } from "@/server/session";

export type KitchenResult = { ok: true; message: string } | { ok: false; message: string } | null;

export const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

/** Run a kitchen action for a location: refresh the page on success, return AppErrors as a message. */
export async function run(locationId: string, fn: (a: Awaited<ReturnType<typeof requireLocationCtx>>) => Promise<string>): Promise<KitchenResult> {
  const a = await requireLocationCtx(locationId);
  try {
    const message = await fn(a);
    refresh();
    return { ok: true, message };
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}
