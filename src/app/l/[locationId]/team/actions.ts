"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { isAppError } from "@/server/errors";
import { addTeamMember, removeTeamMember, resetRoleChecklist, resetTeamPassword, saveRoleChecklist, updateTeamMember } from "@/server/services/team";
import { requireLocationCtx } from "@/server/session";

export type TeamResult = { ok: boolean; message: string; temporaryPassword?: string | null; email?: string } | null;

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

/** Role, locations and checklist from the shared member form. */
function memberFields(form: FormData) {
  const custom = str(form, "useCustom") === "1";
  let permissions: string[] | null = null;
  if (custom) {
    try {
      const parsed = JSON.parse(str(form, "permissions") || "[]");
      permissions = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      permissions = [];
    }
  }
  const allLocations = str(form, "allLocations") === "1";
  return {
    role: str(form, "role"),
    locations: allLocations ? "all" : form.getAll("locationIds").map(String),
    permissions,
  };
}

async function guard(fn: () => Promise<TeamResult>): Promise<TeamResult> {
  try {
    return await fn();
  } catch (e) {
    if (isAppError(e)) return { ok: false, message: e.message };
    throw e;
  }
}

export async function addMemberAction(locationId: string, _prev: TeamResult, form: FormData): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  return guard(async () => {
    const r = await addTeamMember(db, ctx, { ...memberFields(form), name: str(form, "name"), email: str(form, "email"), password: str(form, "password") });
    refresh();
    return r.existingLogin
      ? { ok: true, message: `${r.name} already had an OpsPlated login, so they were added to your team. They sign in with their own password.` }
      : { ok: true, message: `${r.name}'s login is ready. Give them this temporary password. They'll choose their own the first time they sign in.`, temporaryPassword: r.temporaryPassword, email: str(form, "email").trim().toLowerCase() };
  });
}

export async function updateMemberAction(locationId: string, userId: string, _prev: TeamResult, form: FormData): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  return guard(async () => {
    await updateTeamMember(db, ctx, userId, memberFields(form));
    refresh();
    return { ok: true, message: "Saved. Their access changes the next time they open a page." };
  });
}

export async function resetPasswordAction(locationId: string, userId: string, _prev: TeamResult, form: FormData): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  return guard(async () => {
    const r = await resetTeamPassword(db, ctx, userId, str(form, "password") || undefined);
    refresh();
    return { ok: true, message: `${r.name} was signed out. Give them this temporary password; they'll choose their own when they sign in.`, temporaryPassword: r.temporaryPassword };
  });
}

export async function removeMemberAction(locationId: string, userId: string): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  const r = await guard(async () => {
    await removeTeamMember(db, ctx, userId);
    return { ok: true, message: "Removed." };
  });
  if (r?.ok) redirect(`/l/${locationId}/team?removed=1`);
  return r;
}

export async function saveRoleChecklistAction(locationId: string, role: string, _prev: TeamResult, form: FormData): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  return guard(async () => {
    let list: unknown[] = [];
    try {
      const parsed = JSON.parse(str(form, "permissions") || "[]");
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      /* empty checklist */
    }
    const r = await saveRoleChecklist(db, ctx, role, list);
    refresh();
    return { ok: true, message: `Saved the ${r.role} checklist. It applies to every ${r.role.toLowerCase()} without their own checklist, at every location.` };
  });
}

export async function resetRoleChecklistAction(locationId: string, role: string): Promise<TeamResult> {
  const { ctx, db } = await requireLocationCtx(locationId, "members:manage");
  return guard(async () => {
    await resetRoleChecklist(db, ctx, role);
    refresh();
    return { ok: true, message: "Back to the standard checklist." };
  });
}
