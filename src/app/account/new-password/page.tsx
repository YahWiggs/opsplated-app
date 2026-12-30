import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Logo } from "@/components/Logo";
import { requireUser } from "@/server/session";
import { NewPasswordForm } from "./NewPasswordForm";

export const metadata: Metadata = { title: "Choose your password" };

export default async function NewPassword() {
  const user = await requireUser({ allowTemporaryPassword: true });
  if (!(user as { mustChangePassword?: boolean }).mustChangePassword) redirect("/app");
  return (
    <main className="main" style={{ maxWidth: 460, margin: "0 auto" }}>
      <div className="stack">
        <Logo />
        <h1>Welcome, {user.name.split(" ")[0]}</h1>
        <p className="muted">You signed in with a temporary password. Choose your own to keep going. Only you will know it.</p>
        <NewPasswordForm />
      </div>
    </main>
  );
}
