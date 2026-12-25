"use client";
import Link from "next/link";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function ResetForm({ token }: { token: string }) {
  const [state, setState] = useState<"form" | "expired" | "done">("form");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const newPassword = String(f.get("next") ?? "");
    if (newPassword !== String(f.get("confirm") ?? "")) return setError("The two passwords don't match.");
    setPending(true);
    const res = await authClient.resetPassword({ newPassword, token });
    setPending(false);
    if (!res.error) return setState("done");
    if (res.error.code === "INVALID_TOKEN") return setState("expired");
    setError(res.error.status === 429 ? "Too many tries. Wait a minute, then try again." : (res.error.message ?? "Something went wrong. Try again."));
  }

  if (state === "done") {
    return (
      <>
        <p className="notice ok" role="status">Your password is changed. We signed you out on every device.</p>
        <Link className="btn" href="/sign-in">Sign in</Link>
      </>
    );
  }
  if (state === "expired") {
    return (
      <p className="notice bad" role="alert">
        This link has expired or was already used. <Link href="/forgot-password">Send a new one</Link>
      </p>
    );
  }
  return (
    <form onSubmit={onSubmit} className="stack">
      <label className="field">
        New password
        <input name="next" type="password" required minLength={10} maxLength={128} autoComplete="new-password" />
        <span className="muted small">At least 10 characters.</span>
      </label>
      <label className="field">
        New password again
        <input name="confirm" type="password" required minLength={10} maxLength={128} autoComplete="new-password" />
      </label>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Save new password"}</button>
    </form>
  );
}
