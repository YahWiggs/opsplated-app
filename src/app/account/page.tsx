import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/server/session";
import { TwoFactorSetup } from "./TwoFactorSetup";

export const metadata: Metadata = { title: "Account and security" };

export default async function Account() {
  const user = await requireUser();
  return (
    <main className="main" style={{ maxWidth: 720, margin: "0 auto" }}>
      <div className="stack">
        <Link href="/app" className="small">← Back</Link>
        <h1>Account and security</h1>
        <div className="card stack">
          <p><b>{user.name}</b></p>
          <p className="muted">{user.email}</p>
        </div>
        <TwoFactorSetup enabled={Boolean((user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled)} />
      </div>
    </main>
  );
}
