import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { emailEnabled } from "@/server/email";
import { AuthForm } from "../AuthForm";

export const metadata: Metadata = { title: "Sign in" };

export default function SignIn() {
  return (
    <main className="auth">
      <div className="card">
        <Logo />
        <h1>Sign in</h1>
        <AuthForm mode="sign-in" canReset={emailEnabled()} />
      </div>
    </main>
  );
}
