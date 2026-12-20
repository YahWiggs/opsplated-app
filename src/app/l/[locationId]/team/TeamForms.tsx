"use client";
import { useActionState, useState } from "react";
import { CONFIGURABLE_ROLES, DEFAULT_GRANTS, normalizePermissions, Permission, PERMISSION_GROUPS, Role, ROLE_BLURB, ROLE_LABEL } from "@/domain/permissions";
import {
  addMemberAction,
  removeMemberAction,
  resetPasswordAction,
  resetRoleChecklistAction,
  saveRoleChecklistAction,
  TeamResult,
  updateMemberAction,
} from "./actions";

const ALL_ITEMS = PERMISSION_GROUPS.flatMap((g) => g.items);

/** Check an item and what it needs; uncheck an item and whatever needs it. */
function toggle(current: Set<Permission>, key: Permission, on: boolean): Set<Permission> {
  const next = new Set(current);
  if (on) {
    for (const p of normalizePermissions([...next, key])) next.add(p);
  } else {
    next.delete(key);
    let changed = true;
    while (changed) {
      changed = false;
      for (const i of ALL_ITEMS) {
        if (next.has(i.key) && i.requires?.some((r) => !next.has(r))) {
          next.delete(i.key);
          changed = true;
        }
      }
    }
  }
  return next;
}

export function PermissionChecklist({
  value,
  onChange,
  locked,
  readOnly,
}: {
  value: Set<Permission>;
  onChange?: (next: Set<Permission>) => void;
  /** Items the person editing can't hand out (they don't have them). */
  locked?: Set<Permission>;
  readOnly?: boolean;
}) {
  return (
    <div className="perm-groups">
      {PERMISSION_GROUPS.map((g) => (
        <fieldset key={g.title} className="perm-group">
          <legend>{g.title}</legend>
          {g.items.map((i) => {
            const disabled = readOnly || (locked?.has(i.key) && !value.has(i.key));
            return (
              <label key={i.key} className={`perm-item${disabled ? " disabled" : ""}`}>
                <input
                  type="checkbox"
                  checked={value.has(i.key)}
                  disabled={disabled}
                  onChange={(e) => onChange?.(toggle(value, i.key, e.target.checked))}
                />
                <span>
                  {i.label}
                  {i.help && <span className="small muted perm-help">{i.help}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

function Result({ r }: { r: TeamResult }) {
  const [copied, setCopied] = useState(false);
  if (!r) return null;
  return (
    <div className={`notice ${r.ok ? "ok" : "bad"} stack`} role="status" style={{ gap: 8 }}>
      <span>{r.message}</span>
      {r.temporaryPassword && (
        <div className="row">
          {r.email && <span>Email: <b>{r.email}</b></span>}
          <span>Temporary password: <code className="temp-pw">{r.temporaryPassword}</code></span>
          <button
            type="button"
            className="btn small secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(r.temporaryPassword ?? "");
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      {r.temporaryPassword && <span className="small">This is the only time it&apos;s shown.</span>}
    </div>
  );
}

interface MemberFormProps {
  locationId: string;
  locations: { id: string; name: string }[];
  /** Roles the person editing may give. */
  roles: Role[];
  checklists: Record<Exclude<Role, "owner">, Permission[]>;
  /** Permissions the person editing has; everything else is locked. Undefined = owner (nothing locked). */
  actorPermissions?: Permission[];
  canGiveAllLocations: boolean;
  /** Set for editing an existing person. */
  existing?: { userId: string; role: Role; allLocations: boolean; locationIds: string[]; customPermissions: Permission[] | null };
  defaultLocationId: string;
}

export function MemberForm(p: MemberFormProps) {
  const editing = Boolean(p.existing);
  const action = editing ? updateMemberAction.bind(null, p.locationId, p.existing!.userId) : addMemberAction.bind(null, p.locationId);
  const [result, formAction, pending] = useActionState(action, null);
  const firstRole = p.roles.includes("employee") ? "employee" : p.roles[0];
  const [role, setRole] = useState<Role>(p.existing?.role ?? firstRole);
  const [allLocations, setAllLocations] = useState(p.existing?.allLocations ?? false);
  const [custom, setCustom] = useState(Boolean(p.existing?.customPermissions));
  const [perms, setPerms] = useState<Set<Permission>>(
    new Set(p.existing?.customPermissions ?? (role === "owner" ? [] : p.checklists[role as Exclude<Role, "owner">])),
  );
  const locked = p.actorPermissions ? new Set(ALL_ITEMS.map((i) => i.key).filter((k) => !p.actorPermissions!.includes(k) || k === "members:manage")) : undefined;
  const roleList = role === "owner" ? null : p.checklists[role as Exclude<Role, "owner">];

  return (
    <form action={formAction} className="card stack" key={editing ? undefined : result?.temporaryPassword ?? "new"}>
      {!editing && (
        <div className="grid2">
          <label className="field">Name<input name="name" required autoComplete="off" /></label>
          <label className="field">Email (their sign-in)<input name="email" type="email" required autoComplete="off" /></label>
        </div>
      )}
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
        <legend className="field" style={{ fontWeight: 700 }}>Role</legend>
        <div className="role-picker">
          {p.roles.map((r) => (
            <label key={r} className={`role-option${role === r ? " on" : ""}`}>
              <input
                type="radio"
                name="role"
                value={r}
                checked={role === r}
                onChange={() => {
                  setRole(r);
                  if (!custom && r !== "owner") setPerms(new Set(p.checklists[r as Exclude<Role, "owner">]));
                }}
              />
              <b>{ROLE_LABEL[r]}</b>
              <span className="small muted">{ROLE_BLURB[r]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
        <legend className="field" style={{ fontWeight: 700 }}>Locations</legend>
        {p.canGiveAllLocations && (
          <label className="check">
            <input type="checkbox" name="allLocations" value="1" checked={allLocations} onChange={(e) => setAllLocations(e.target.checked)} /> Every location, including ones added later
          </label>
        )}
        {!allLocations && (
          <div className="row">
            {p.locations.map((l) => (
              <label key={l.id} className="check">
                <input
                  type="checkbox"
                  name="locationIds"
                  value={l.id}
                  defaultChecked={p.existing ? p.existing.locationIds.includes(l.id) : l.id === p.defaultLocationId}
                />{" "}
                {l.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      {role !== "owner" && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
          <legend className="field" style={{ fontWeight: 700 }}>What they can see and do</legend>
          <label className="check">
            <input type="radio" name="useCustom" value="0" checked={!custom} onChange={() => setCustom(false)} /> Use the {ROLE_LABEL[role]} checklist
          </label>
          <label className="check">
            <input
              type="radio"
              name="useCustom"
              value="1"
              checked={custom}
              onChange={() => {
                setCustom(true);
                if (roleList) setPerms(new Set(roleList));
              }}
            />{" "}
            Give this person their own checklist
          </label>
          <input type="hidden" name="permissions" value={JSON.stringify([...perms])} />
          {custom ? (
            <PermissionChecklist value={perms} onChange={setPerms} locked={locked} />
          ) : (
            roleList && (
              <details>
                <summary className="small">See the {ROLE_LABEL[role]} checklist</summary>
                <PermissionChecklist value={new Set(roleList)} readOnly />
              </details>
            )
          )}
        </fieldset>
      )}
      {role === "owner" && <p className="notice info">Owners see and can change everything, including every login.</p>}

      {!editing && (
        <label className="field">
          Temporary password (optional)
          <input name="password" type="text" minLength={10} autoComplete="new-password" placeholder="Leave blank to make one up for you" />
          <span className="small muted">They&apos;ll be asked to choose their own the first time they sign in.</span>
        </label>
      )}
      <Result r={result} />
      <button className="btn" disabled={pending} style={{ justifySelf: "start" }}>{editing ? "Save changes" : "Create login"}</button>
    </form>
  );
}

export function ResetPassword({ locationId, userId }: { locationId: string; userId: string }) {
  const [result, action, pending] = useActionState(resetPasswordAction.bind(null, locationId, userId), null);
  return (
    <form action={action} className="card stack">
      <h2>Password</h2>
      <p className="small muted">Forgot their password? Give them a new temporary one. This signs them out on every device.</p>
      <label className="field">
        New temporary password (optional)
        <input name="password" type="text" minLength={10} autoComplete="new-password" placeholder="Leave blank to make one up for you" />
      </label>
      <Result r={result} />
      <button className="btn secondary" disabled={pending} style={{ justifySelf: "start" }}>Reset password</button>
    </form>
  );
}

export function RemoveMember({ locationId, userId, name }: { locationId: string; userId: string; name: string }) {
  const [result, action, pending] = useActionState(removeMemberAction.bind(null, locationId, userId), null);
  const [sure, setSure] = useState(false);
  return (
    <form action={action} className="card stack">
      <h2>Remove from team</h2>
      <p className="small muted">{name} loses access to every location right away. Their past entries (temps, counts, notes) stay.</p>
      <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Yes, remove {name}</label>
      <Result r={result} />
      <button className="btn danger" disabled={pending || !sure} style={{ justifySelf: "start" }}>Remove access</button>
    </form>
  );
}

export function RoleChecklistEditor({ locationId, role, value, editable, customized }: { locationId: string; role: Exclude<Role, "owner">; value: Permission[]; editable: boolean; customized: boolean }) {
  const [perms, setPerms] = useState(new Set(value));
  const [saved, save, saving] = useActionState(saveRoleChecklistAction.bind(null, locationId, role), null);
  const [reset, doReset, resetting] = useActionState(resetRoleChecklistAction.bind(null, locationId, role), null);
  return (
    <section className="card stack" id={role}>
      <div className="spread">
        <div>
          <h2>{ROLE_LABEL[role]}</h2>
          <p className="small muted">{ROLE_BLURB[role]}</p>
        </div>
        {customized ? <span className="pill">Customized</span> : <span className="pill ok">Standard</span>}
      </div>
      <form action={save} className="stack">
        <input type="hidden" name="permissions" value={JSON.stringify([...perms])} />
        <PermissionChecklist value={perms} onChange={setPerms} readOnly={!editable} />
        <Result r={saved} />
        {editable && (
          <div className="row">
            <button className="btn" disabled={saving}>Save {ROLE_LABEL[role]} checklist</button>
          </div>
        )}
      </form>
      {editable && customized && (
        <form action={doReset} className="row" onSubmit={() => setPerms(new Set(normalizePermissions(DEFAULT_GRANTS[role])))}>
          <button className="btn small secondary" disabled={resetting}>Go back to the standard checklist</button>
          <Result r={reset} />
        </form>
      )}
    </section>
  );
}

export const ROLE_ORDER = CONFIGURABLE_ROLES;
