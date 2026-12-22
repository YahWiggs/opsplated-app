import type { Metadata } from "next";
import Link from "next/link";
import { CONFIGURABLE_ROLES, Role, ROLE_LABEL } from "@/domain/permissions";
import { getRoleChecklists, listTeam, listTeamLocations } from "@/server/services/team";
import { requireLocationCtx } from "@/server/session";
import { ViewAsButton } from "@/components/ViewAsButton";
import { MemberForm } from "./TeamForms";

export const metadata: Metadata = { title: "Team" };

const ago = (d: Date | null) => {
  if (!d) return "Never signed in";
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return days <= 0 ? "Active today" : days === 1 ? "Active yesterday" : `Active ${days} days ago`;
};

export default async function Team({ params, searchParams }: PageProps<"/l/[locationId]/team">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  const [team, locs, checklists] = await Promise.all([listTeam(db, ctx), listTeamLocations(db, ctx), getRoleChecklists(db, ctx)]);
  const owner = ctx.role === "owner";
  const names = new Map(locs.map((l) => [l.id, l.name]));
  const roles: Role[] = owner ? ["owner", ...CONFIGURABLE_ROLES] : ["shift_lead", "employee", "viewer"];
  const base = `/l/${locationId}/team`;

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1>Team and logins</h1>
          <p className="muted">Give each person their own login. Owners see everything; you choose what managers and team members can see.</p>
        </div>
        <Link className="btn secondary" href={`${base}/roles`}>{owner ? "Set what each role can see" : "What each role can see"}</Link>
      </div>
      {sp.removed && <p className="notice ok" role="status">Removed from your team.</p>}

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Name</th><th>Role</th><th>Locations</th><th>Access</th><th>Status</th>{owner && <th><span className="sr-only">View as</span></th>}</tr>
          </thead>
          <tbody>
            {team.map((m) => (
              <tr key={m.userId}>
                <td>
                  <Link href={`${base}/${m.userId}`}><b>{m.name}</b></Link>
                  {m.isYou && <span className="pill" style={{ marginLeft: 6 }}>You</span>}
                  <div className="small muted">{m.email}</div>
                </td>
                <td>{ROLE_LABEL[m.role]}</td>
                <td className="small">{m.allLocations ? "Every location" : m.locationIds.map((l) => names.get(l) ?? "Another location").join(", ")}</td>
                <td className="small">{m.role === "owner" ? "Everything" : m.customPermissions ? <span className="pill warn">Own checklist</span> : `${ROLE_LABEL[m.role]} checklist`}</td>
                <td className="small">{m.mustChangePassword ? <span className="pill warn">Temporary password</span> : ago(m.lastActive)}</td>
                {owner && <td>{m.role !== "owner" && !m.isYou && <ViewAsButton locationId={locationId} userId={m.userId} name={m.name} />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Add a person</h2>
      <MemberForm
        locationId={locationId}
        locations={locs}
        roles={roles}
        checklists={checklists}
        actorPermissions={owner ? undefined : [...(ctx.permissions ?? [])]}
        canGiveAllLocations={owner}
        defaultLocationId={locationId}
      />
    </div>
  );
}
