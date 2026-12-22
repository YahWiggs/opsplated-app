"use client";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function ForgotForm() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    const res = await authClient.requestPasswordReset({ email, redirectTo: `${window.location.origin}/reset-password` });
    setPending(false);
    if (res.error) {
      setError(res.error.status === 429 ? "Too many tries. Wait 10 minutes, then try again." : (res.error.message ?? "Something went wrong. Try again."));
      return;
    }
    setSentTo(email);
  }

  if (sentTo) {
    return (
      <p className="notice ok" role="status">
        If {sentTo} has an account, a link to choose a new password is on its way. It can take a few minutes, so check your spam folder too.
      </p>
    );
  }
  return (
    <form onSubmit={onSubmit} className="stack">
      <p className="muted">Enter the email you sign in with, and we&apos;ll send you a link to choose a new one.</p>
      <label className="field">
        Email
        <input name="email" type="email" autoComplete="email" required />
      </label>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Send the link"}</button>
    </form>
  );
}
