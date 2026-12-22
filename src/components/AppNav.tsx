"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import type { NavAccess } from "@/server/navAccess";
import { Logo } from "./Logo";

interface Props {
  locationId: string;
  locations: { id: string; name: string }[];
  access: NavAccess;
  /** Owners of paying accounts get a Billing link. */
  billing?: boolean;
  /** An owner is viewing as this person: account and sign-out would act on the owner, so they are off. */
  viewing?: boolean;
}

export function AppNav({ locationId, locations, access: a, billing, viewing }: Props) {
  const path = usePathname();
  const router = useRouter();
  const base = `/l/${locationId}`;
  const inventoryHref = a.inventoryManage ? `${base}/inventory` : `${base}/inventory/counts`;
  const items = [
    { href: base, label: a.overview ? "Overview" : "Home", exact: true, show: true },
    { href: `${base}/invoices`, label: "Invoices", show: a.invoices },
    { href: `${base}/sales`, label: "Sales", show: a.sales },
    { href: inventoryHref, label: "Inventory", show: a.inventory },
    { href: `${base}/recipes`, label: "Recipes", show: a.recipes },
    { href: `${base}/kitchen`, label: "Kitchen", show: a.kitchen },
    { href: `${base}/schedule`, label: "Schedule", show: a.schedule },
    { href: `${base}/labor`, label: "Labor", show: a.labor },
    { href: `${base}/tips`, label: "Tips", show: a.labor },
    { href: `${base}/reports`, label: "Reports", show: a.reports },
    { href: `${base}/team`, label: "Team", show: a.team },
    { href: `${base}/settings`, label: "Settings", show: a.settings },
    { href: `/billing/${locationId}`, label: "Billing", show: Boolean(billing) },
  ].filter((i) => i.show);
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
          {viewing ? (
            <>
              <span className="nav-off" title="Off while you view as someone else">Account and security</span>
              <span className="nav-off" title="Off while you view as someone else">Sign out</span>
            </>
          ) : (
            <>
              <Link href="/account" style={{ color: "#b5c2dc", padding: "8px 12px", display: "block", fontWeight: 600, fontSize: 14 }}>Account and security</Link>
              <form action={signOut}><button>Sign out</button></form>
            </>
          )}
        </div>
      </aside>
      <header className="topbar">
        <Link href="/app" style={{ textDecoration: "none" }}><Logo size={30} /></Link>
        {switcher}
      </header>
      <nav className="phonenav" aria-label="Main">
        <Link href={base} aria-current={current(base, true)}>{a.overview ? "Overview" : "Home"}</Link>
        {a.temps && <Link href={`${base}/kitchen/temps`} aria-current={current(`${base}/kitchen/temps`)}>Temps</Link>}
        {a.schedule && <Link href={`${base}/schedule`} aria-current={current(`${base}/schedule`)}>Schedule</Link>}
        {a.invoiceUpload && <Link href={`${base}/invoices`} aria-current={current(`${base}/invoices`)}>Upload</Link>}
        {a.count && <Link href={`${base}/inventory/counts`} aria-current={current(`${base}/inventory`)}>Count</Link>}
        <Link href={`${base}/more`} aria-current={current(`${base}/more`)}>More</Link>
      </nav>
    </>
  );
}
