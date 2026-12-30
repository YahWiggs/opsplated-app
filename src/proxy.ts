import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { VIEW_AS_WRITE_HEADER } from "@/domain/viewAs";

/**
 * Only runs while an owner is using "View as employee". Pages can't see the request method, so this
 * marks the ones that would change something. The server refuses them (see server/viewing.ts).
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  if (request.method === "GET" || request.method === "HEAD") headers.delete(VIEW_AS_WRITE_HEADER);
  else headers.set(VIEW_AS_WRITE_HEADER, "1");
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    { source: "/l/:path*", has: [{ type: "cookie", key: "opsplated_view_as" }] },
    { source: "/api/locations/:path*", has: [{ type: "cookie", key: "opsplated_view_as" }] },
  ],
};
