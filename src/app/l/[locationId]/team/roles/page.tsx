import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { rolePermissions } from "@/db/schema";
import { CONFIGURABLE_ROLES, ROLE_LABEL } from "@/domain/permissions";
import { getRoleChecklists } from "@/server/services/team";
import { requireLocationCtx } from "@/server/session";
import { RoleChecklistEditor } from "../TeamForms";

export const metadata: Metadata = { title: "What each role can see" };

export default async function Roles({ params }: PageProps<"/l/[locationId]/team/roles">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  const [checklists, saved] = await Promise.all([
    getRoleChecklists(db, ctx),
    db.select({ role: rolePermissions.role }).from(rolePermissions).where(eq(rolePermissions.organizationId, ctx.organizationId)),
  ]);
  const owner = ctx.role === "owner";
  const customized = new Set(saved.map((s) => s.role));
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/team`}>← Team</Link></p>
      <div>
        <h1>What each role can see</h1>
        <p className="muted">
          Owners always see everything. Each checklist applies to everyone in that role at every location, unless you gave someone their own checklist.
          {!owner && " Only an owner can change these."}
        </p>
      </div>
      <nav className="row small">{CONFIGURABLE_ROLES.map((r) => <a key={r} href={`#${r}`}>{ROLE_LABEL[r]}</a>)}</nav>
      {CONFIGURABLE_ROLES.map((r) => (
        <RoleChecklistEditor key={r} locationId={locationId} role={r} value={checklists[r]} editable={owner} customized={customized.has(r)} />
      ))}
    </div>
  );
}
