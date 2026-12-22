import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { ResetForm } from "./ResetForm";

// The address holds the reset token, so never pass it on to another site.
export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer", robots: { index: false } };

export default async function ResetPassword({ searchParams }: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  return (
    <main className="auth">
      <div className="card">
        <Logo />
        <h1>Choose a new password</h1>
        {typeof token === "string" && token ? (
          <ResetForm token={token} />
        ) : (
          <p className="notice bad">This link is incomplete. <Link href="/forgot-password">Send a new one</Link></p>
        )}
      </div>
    </main>
  );
}
