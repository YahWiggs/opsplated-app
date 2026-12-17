import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { AuthForm } from "../AuthForm";

export const metadata: Metadata = { title: "Create account" };

export default function SignUp() {
  return (
    <main className="auth">
      <div className="card">
        <Logo />
        <h1>Run your restaurant. Not your spreadsheets.</h1>
        <p className="muted">Create your account, then set up your first location.</p>
        <AuthForm mode="sign-up" />
      </div>
    </main>
  );
}
