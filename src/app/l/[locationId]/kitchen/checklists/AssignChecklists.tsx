"use client";
import Link from "next/link";
import { useState } from "react";
import { SHIFTS } from "@/domain/checklistTemplates";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

interface Login {
  userId: string;
  name: string;
  email: string;
  seesChecklists: boolean;
  runsKitchen: boolean;
  assigned: string[];
}

const GROUPS = [...SHIFTS, { key: null, label: "Any shift" }];

/**
 * Choose which cleaning and stocking checklists a person sees: every one (the usual shift and
 * position buttons) or only the ones ticked. On the employee page it also picks their login.
 */
export function AssignChecklists({
  action,
  checklists,
  logins,
  selected,
  suggested = false,
  pickLogin = false,
  setupHref,
  teamHref,
  place,
}: {
  action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
  checklists: { id: string; name: string; shift: string | null; active: boolean }[];
  logins: Login[];
  selected: string | null;
  /** The selected login is a guess from their name or email that nobody has saved yet. */
  suggested?: boolean;
  pickLogin?: boolean;
  setupHref: string;
  teamHref?: string;
  /** Location name, when the person could work at more than one. */
  place?: string;
}) {
  const [userId, setUserId] = useState(selected ?? "");
  const login = logins.find((l) => l.userId === userId);
  const [only, setOnly] = useState(!!login?.assigned.length);
  const [picked, setPicked] = useState(new Set(login?.assigned));
  const choose = (id: string) => {
    const next = logins.find((l) => l.userId === id);
    setUserId(id);
    setOnly(!!next?.assigned.length);
    setPicked(new Set(next?.assigned));
  };
  const team = teamHref ? <Link href={teamHref}>Team page</Link> : "Team page";
  const shown = checklists.filter((c) => c.active || picked.has(c.id));
  const twins = (l: Login) => logins.some((x) => x !== l && x.name === l.name);

  return (
    <section className="stack" id="checklists">
      <h2>{pickLogin ? "Login and checklists" : "Cleaning and stocking checklists"}{place ? ` at ${place}` : ""}</h2>
      {pickLogin && logins.length === 0 ? (
        <div className="card muted">There&apos;s no login to pick yet. Add this person&apos;s login on the {team} first.</div>
      ) : (
        <ActionForm action={action} submitLabel={pickLogin ? "Save login and checklists" : "Save checklists"}>
          {pickLogin && (
            <label className="field" style={{ maxWidth: 420 }}>
              Their login
              <select name="userId" value={userId} onChange={(e) => choose(e.target.value)}>
                <option value="">No login</option>
                {logins.map((l) => <option key={l.userId} value={l.userId}>{l.name}{twins(l) ? ` (${l.email})` : ""}</option>)}
              </select>
            </label>
          )}
          {pickLogin && !login && <p className="small muted">Pick their login so they see their own shifts, can swap them, and get their checklists. The names don&apos;t have to match. If they don&apos;t have one, add it on the {team}.</p>}
          {suggested && userId === selected && <p className="small muted">This is our guess from their name or email. Check it&apos;s the right person, then save.</p>}
          {login && (
            <>
              <label className="check">
                <input type="radio" name="mode" value="all" checked={!only} onChange={() => setOnly(false)} /> Every checklist. They pick their shift and position.
              </label>
              <label className="check">
                <input type="radio" name="mode" value="only" checked={only} onChange={() => setOnly(true)} /> Only the checklists I assign
              </label>
              {only && shown.length === 0 && <p className="notice info">No checklists yet. <Link href={setupHref}>Set up checklists</Link></p>}
              {only && shown.length > 0 && (
                <div className="perm-groups">
                  {GROUPS.map((g) => {
                    const group = shown.filter((c) => c.shift === g.key);
                    return group.length === 0 ? null : (
                      <fieldset key={g.label} className="perm-group">
                        <legend>{g.label}</legend>
                        {group.map((c) => (
                          <label key={c.id} className="perm-item">
                            <input
                              type="checkbox"
                              name="checklistId"
                              value={c.id}
                              checked={picked.has(c.id)}
                              onChange={(e) => {
                                const next = new Set(picked);
                                if (e.target.checked) next.add(c.id);
                                else next.delete(c.id);
                                setPicked(next);
                              }}
                            />
                            <span>{c.name}{!c.active && <span className="muted"> (inactive)</span>}</span>
                          </label>
                        ))}
                      </fieldset>
                    );
                  })}
                </div>
              )}
              {login.runsKitchen && only && <p className="small muted">{login.name} runs the kitchen, so these open first and they can still switch to all checklists.</p>}
              {!login.seesChecklists && <p className="notice warn">{login.name}&apos;s login doesn&apos;t include Checklists yet. Turn it on for them on the {team}.</p>}
            </>
          )}
        </ActionForm>
      )}
    </section>
  );
}
