import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { runPendingJobs } from "@/server/jobs";
import { runEmailAlerts } from "@/server/services/emailAlerts";
import { syncDueTemplates } from "@/server/services/franchiseSync";
import { getStorage } from "@/server/storage";

export const maxDuration = 300;

/** Cron entry point: Authorization: Bearer $CRON_SECRET */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const processed = await runPendingJobs(getDb(), getStorage(), 50);
  const setsSynced = await syncDueTemplates(getDb());
  const alerts = await runEmailAlerts(getDb(), new URL(req.url).origin);
  return Response.json({ processed, setsSynced, alerts });
}
