"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/Logo";
import { authClient } from "@/lib/auth-client";

export default function TwoFactor() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [backup, setBackup] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
    const res = backup
      ? await authClient.twoFactor.verifyBackupCode({ code })
      : await authClient.twoFactor.verifyTotp({ code, trustDevice: false });
    if (res.error) return setError(res.error.message ?? "That code didn't work.");
    router.push("/app");
    router.refresh();
  }

  return (
    <main className="auth">
      <form className="card" onSubmit={onSubmit}>
        <Logo />
        <h1>Enter your code</h1>
        <label className="field">
          {backup ? "Backup code" : "6-digit code from your authenticator app"}
          <input name="code" inputMode={backup ? "text" : "numeric"} autoComplete="one-time-code" required />
        </label>
        {error && <p className="notice bad" role="alert">{error}</p>}
        <button className="btn">Verify</button>
        <button type="button" className="btn secondary" onClick={() => setBackup(!backup)}>
          {backup ? "Use authenticator code" : "Use a backup code"}
        </button>
      </form>
    </main>
  );
}
