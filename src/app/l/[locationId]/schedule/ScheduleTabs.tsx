"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function ScheduleTabs({ base, tabs }: { base: string; tabs: { href: string; label: string; count?: number }[] }) {
  const path = usePathname();
  return (
    <nav className="sched-tabs no-print" aria-label="Schedule">
      {tabs.map((t) => {
        const href = base + t.href;
        const on = t.href === "" ? path === base : path.startsWith(href);
        return <Link key={t.href} href={href} aria-current={on ? "page" : undefined}>{t.label}{t.count ? <span className="tab-count" aria-label={`${t.count} waiting for you`}>{t.count}</span> : null}</Link>;
      })}
    </nav>
  );
}
