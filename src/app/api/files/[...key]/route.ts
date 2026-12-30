import { headers } from "next/headers";
import { getDb } from "@/db/client";
import { getAuth } from "@/server/auth";
import { resolveLocationAccess } from "@/server/access";
import { requireActivePlan } from "@/server/services/billing";
import { getStorage, localSecret, verifyLocalSignature } from "@/server/storage";

/**
 * Serves files for the local (development) storage driver only. In production
 * S3 issues its own signed URLs. Requires a valid unexpired signature AND a
 * signed-in member of the file's location.
 */
export async function GET(req: Request, { params }: RouteContext<"/api/files/[...key]">) {
  const { key: parts } = await params;
  const key = parts.map(decodeURIComponent).join("/");
  const url = new URL(req.url);
  if (!verifyLocalSignature(localSecret(), key, Number(url.searchParams.get("exp")), url.searchParams.get("sig") ?? "")) {
    return new Response("Link expired", { status: 403 });
  }
  const session = await getAuth().api.getSession({ headers: await headers() });
  const m = key.match(/^org\/([0-9a-f-]{36})\/loc\/([0-9a-f-]{36})\//);
  if (!session || !m) return new Response("Not found", { status: 404 });
  try {
    const ctx = await resolveLocationAccess(getDb(), session.user.id, m[2]);
    if (ctx.organizationId !== m[1]) return new Response("Not found", { status: 404 });
    await requireActivePlan(getDb(), ctx.organizationId);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const bytes = await getStorage().get(key);
  const ext = key.split(".").pop();
  const type = ({ pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", csv: "text/plain; charset=utf-8", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } as Record<string, string>)[ext ?? ""] ?? "application/octet-stream";
  return new Response(Buffer.from(bytes), {
    headers: {
      "content-type": type,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "content-disposition": ext === "xlsx" ? "attachment" : "inline",
    },
  });
}
