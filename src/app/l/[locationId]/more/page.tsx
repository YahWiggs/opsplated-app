import Link from "next/link";
import { can } from "@/server/access";
import { requireLocationCtx } from "@/server/session";

export default async function More({ params }: PageProps<"/l/[locationId]/more">) {
  const { locationId } = await params;
  const { ctx } = await requireLocationCtx(locationId);
  const base = `/l/${locationId}`;
  return (
    <div className="stack">
      <h1>More</h1>
      <div className="card stack">
        <Link href={`${base}/reports`}>Reports</Link>
        {can(ctx.role, "settings:manage") && <Link href={`${base}/settings`}>Settings</Link>}
        <Link href="/account">Account and security</Link>
      </div>
      <p className="muted small">Coming next: inventory counts, recipes and food cost.</p>
    </div>
  );
}
