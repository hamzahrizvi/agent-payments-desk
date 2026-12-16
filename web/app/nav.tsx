"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [["/", "Desk"], ["/approvals", "Approvals"], ["/audit", "Audit log"]];

export default function Nav() {
  const path = usePathname();
  return (
    <>
      {LINKS.map(([href, label]) => (
        <Link key={href} href={href} className={path === href ? "on" : undefined} aria-current={path === href ? "page" : undefined}>{label}</Link>
      ))}
    </>
  );
}
