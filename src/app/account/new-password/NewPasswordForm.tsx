"use client";
import { useActionState } from "react";
import { chooseNewPasswordAction } from "./actions";

export function NewPasswordForm() {
  const [msg, action, pending] = useActionState(chooseNewPasswordAction, null);
  return (
    <form action={action} className="card stack">
      <label className="field">Temporary password<input name="current" type="password" required autoComplete="current-password" /></label>
      <label className="field">New password<input name="next" type="password" required minLength={10} autoComplete="new-password" /></label>
      <label className="field">New password again<input name="confirm" type="password" required minLength={10} autoComplete="new-password" /></label>
      {msg && <p className="notice bad" role="alert">{msg}</p>}
      <button className="btn" disabled={pending}>Save and continue</button>
    </form>
  );
}
