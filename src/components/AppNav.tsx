"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { Logo } from "./Logo";

interface Props {
  locationId: string;
  locations: { id: string; name: string }[];
  canManage: boolean;
  canSeeLabor?: boolean;
}

export function AppNav({ locationId, locations, canManage, canSeeLabor }: Props) {
  const path = usePathname();
  const router = useRouter();
  const base = `/l/${locationId}`;
  const items = [
    { href: base, label: "Overview", exact: true },
    { href: `${base}/invoices`, label: "Invoices" },
    { href: `${base}/sales`, label: "Sales" },
    { href: `${base}/inventory`, label: "Inventory" },
    { href: `${base}/recipes`, label: "Recipes" },
    { href: `${base}/kitchen`, label: "Kitchen" },
    ...(canSeeLabor ? [{ href: `${base}/labor`, label: "Labor" }, { href: `${base}/tips`, label: "Tips" }] : []),
    { href: `${base}/reports`, label: "Reports" },
    ...(canManage ? [{ href: `${base}/settings`, label: "Settings" }] : []),
  ];
  const current = (href: string, exact?: boolean) => (exact ? path === href : path.startsWith(href)) ? "page" : undefined;
  const switcher = (
    <select aria-label="Location" value={locationId} onChange={(e) => router.push(`/l/${e.target.value}`)}>
      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
  async function signOut() {
    await authClient.signOut();
    router.push("/sign-in");
    router.refresh();
  }
  return (
    <>
      <aside className="side">
        <Link href="/app" style={{ textDecoration: "none" }}><Logo /></Link>
        {switcher}
        <nav aria-label="Main">
          {items.map((i) => <Link key={i.href} href={i.href} aria-current={current(i.href, i.exact)}>{i.label}</Link>)}
        </nav>
        <div style={{ marginTop: "auto" }}>
          <Link href="/account" style={{ color: "#b5c2dc", padding: "8px 12px", display: "block", fontWeight: 600, fontSize: 14 }}>Account and security</Link>
          <form action={signOut}><button>Sign out</button></form>
        </div>
      </aside>
      <header className="topbar">
        <Link href="/app" style={{ textDecoration: "none" }}><Logo size={30} /></Link>
        {switcher}
      </header>
      <nav className="bottomnav" aria-label="Main">
        <Link href={base} aria-current={current(base, true)}>Overview</Link>
        <Link href={`${base}/invoices`} aria-current={current(`${base}/invoices`)}>Upload</Link>
        <Link href={`${base}/inventory/counts`} aria-current={current(`${base}/inventory`)}>Count</Link>
        <Link href={`${base}/more`} aria-current={current(`${base}/more`)}>More</Link>
      </nav>
    </>
  );
}
