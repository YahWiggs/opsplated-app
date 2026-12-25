import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { emailEnabled } from "@/server/email";
import { ForgotForm } from "./ForgotForm";

export const metadata: Metadata = { title: "Forgot password" };

export default function ForgotPassword() {
  return (
    <main className="auth">
      <div className="card">
        <Logo />
        <h1>Forgot your password?</h1>
        {emailEnabled() ? <ForgotForm /> : <p className="muted">Password emails aren&apos;t set up yet. Ask your store&apos;s owner for a new temporary password.</p>}
        <p className="small"><Link href="/sign-in">Back to sign in</Link></p>
      </div>
    </main>
  );
}
