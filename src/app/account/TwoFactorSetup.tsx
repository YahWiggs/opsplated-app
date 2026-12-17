"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function TwoFactorSetup({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<"idle" | "password" | "verify" | "done">("idle");
  const [uri, setUri] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password"));
    const res = enabled ? await authClient.twoFactor.disable({ password }) : await authClient.twoFactor.enable({ password });
    if (res.error) return setError(res.error.message ?? "That didn't work.");
    if (enabled) {
      router.refresh();
      return setStep("idle");
    }
    const data = res.data as { totpURI: string; backupCodes: string[] };
    setUri(data.totpURI);
    setCodes(data.backupCodes);
    setStep("verify");
  }

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    const res = await authClient.twoFactor.verifyTotp({ code });
    if (res.error) return setError(res.error.message ?? "That code didn't work.");
    setStep("done");
    router.refresh();
  }

  return (
    <div className="card stack">
      <h3>Two-step sign-in</h3>
      <p className="muted">{enabled ? "On. You'll enter a code from your authenticator app when you sign in." : "Recommended for owners. Uses an authenticator app such as Google Authenticator or 1Password."}</p>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {step === "idle" && <button className={enabled ? "btn secondary" : "btn"} style={{ justifySelf: "start" }} onClick={() => { setError(null); setStep("password"); }}>{enabled ? "Turn off" : "Turn on"}</button>}
      {step === "password" && (
        <form onSubmit={start} className="stack">
          <label className="field">Confirm your password<input type="password" name="password" autoComplete="current-password" required /></label>
          <button className="btn" style={{ justifySelf: "start" }}>Continue</button>
        </form>
      )}
      {step === "verify" && uri && (
        <form onSubmit={verify} className="stack">
          <p>Add this key to your authenticator app (open it on this device, or type the secret):</p>
          <p><a href={uri}>Open in authenticator app</a></p>
          <p className="small muted" style={{ wordBreak: "break-all" }}>{new URL(uri).searchParams.get("secret")}</p>
          <p><b>Save these backup codes somewhere safe.</b> Each works once if you lose your phone.</p>
          <pre className="card" style={{ fontFamily: "var(--mono)", margin: 0 }}>{codes.join("\n")}</pre>
          <label className="field">Enter the 6-digit code from the app<input name="code" inputMode="numeric" autoComplete="one-time-code" required /></label>
          <button className="btn" style={{ justifySelf: "start" }}>Turn on two-step sign-in</button>
        </form>
      )}
      {step === "done" && <p className="notice ok">Two-step sign-in is on.</p>}
    </div>
  );
}
