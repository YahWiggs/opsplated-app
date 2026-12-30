import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CONFIGURABLE_ROLES, Role, ROLE_LABEL } from "@/domain/permissions";
import { ViewAsButton } from "@/components/ViewAsButton";
import { can } from "@/server/access";
import { isAppError } from "@/server/errors";
import { assignableChecklists, checklistLogins } from "@/server/services/checklistAssignments";
import { getRoleChecklists, getTeamMember, listTeamLocations } from "@/server/services/team";
import { requireLocationCtx } from "@/server/session";
import { AssignChecklists } from "../../kitchen/checklists/AssignChecklists";
import { assignChecklistsAction } from "../../kitchen/extraActions";
import { MemberForm, RemoveMember, ResetPassword } from "../TeamForms";

export const metadata: Metadata = { title: "Team member" };

const MANAGER_ASSIGNABLE: Role[] = ["shift_lead", "employee", "viewer"];

export default async function Member({ params }: PageProps<"/l/[locationId]/team/[userId]">) {
  const { locationId, userId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  const member = await getTeamMember(db, ctx, userId).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const [locs, checklists] = await Promise.all([listTeamLocations(db, ctx), getRoleChecklists(db, ctx)]);
  const [logins, lists] = can(ctx, "ops:manage") ? await Promise.all([checklistLogins(db, ctx), assignableChecklists(db, ctx)]) : [[], []];
  const login = logins.find((l) => l.userId === userId);
  const owner = ctx.role === "owner";
  const mine = new Set(locs.map((l) => l.id));
  const editable =
    !member.isYou &&
    (owner || (MANAGER_ASSIGNABLE.includes(member.role) && !member.allLocations && member.locationIds.every((l) => mine.has(l))));
  const back = <p className="small"><Link href={`/l/${locationId}/team`}>← Team</Link></p>;

  return (
    <div className="stack" style={{ maxWidth: 900 }}>
      {back}
      <div className="spread">
        <div>
          <h1>{member.name}</h1>
          <p className="muted">{member.email} · {ROLE_LABEL[member.role]}</p>
        </div>
        {owner && !member.isYou && member.role !== "owner" && (
          <ViewAsButton locationId={locationId} userId={member.userId} name={member.name} label={`View as ${member.name.split(" ")[0]}`} />
        )}
      </div>
      {!editable ? (
        <p className="notice info">
          {member.isYou
            ? "This is your own login. Another owner can change it. Your password and two-factor are under Account and security."
            : "Only an owner can change this person."}
        </p>
      ) : (
        <>
          <MemberForm
            locationId={locationId}
            locations={locs}
            roles={owner ? ["owner", ...CONFIGURABLE_ROLES] : MANAGER_ASSIGNABLE}
            checklists={checklists}
            actorPermissions={owner ? undefined : [...(ctx.permissions ?? [])]}
            canGiveAllLocations={owner}
            existing={member}
            defaultLocationId={locationId}
          />
        </>
      )}
      {login && (
        <AssignChecklists
          action={assignChecklistsAction.bind(null, locationId, login.userId)}
          checklists={lists}
          logins={[login]}
          selected={login.userId}
          setupHref={`/l/${locationId}/kitchen/checklists?view=setup`}
          place={locs.length > 1 ? locs.find((l) => l.id === locationId)?.name : undefined}
        />
      )}
      {editable && (
        <>
          <ResetPassword locationId={locationId} userId={member.userId} />
          <RemoveMember locationId={locationId} userId={member.userId} name={member.name} />
        </>
      )}
    </div>
  );
}
