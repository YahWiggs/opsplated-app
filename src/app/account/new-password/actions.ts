"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getAuth, getSessionUser } from "@/server/auth";
import { clearTemporaryPassword } from "@/server/services/team";

export async function chooseNewPasswordAction(_prev: string | null, form: FormData): Promise<string | null> {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");
  const current = String(form.get("current") ?? "");
  const next = String(form.get("next") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  if (next.length < 10) return "Your new password needs at least 10 characters.";
  if (next !== confirm) return "The two new passwords don't match.";
  if (next === current) return "Pick a password that's different from the temporary one.";
  try {
    await getAuth().api.changePassword({ body: { currentPassword: current, newPassword: next, revokeOtherSessions: true }, headers: await headers() });
  } catch {
    return "That temporary password isn't right. Check it with whoever set up your login.";
  }
  await clearTemporaryPassword(getDb(), user.id);
  redirect("/app");
}
