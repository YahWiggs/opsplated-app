"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function ScheduleTabs({ base, tabs }: { base: string; tabs: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav className="sched-tabs no-print" aria-label="Schedule">
      {tabs.map((t) => {
        const href = base + t.href;
        const on = t.href === "" ? path === base : path.startsWith(href);
        return <Link key={t.href} href={href} aria-current={on ? "page" : undefined}>{t.label}</Link>;
      })}
    </nav>
  );
}
