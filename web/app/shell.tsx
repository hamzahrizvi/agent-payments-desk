"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useState } from "react";
import { Metrics } from "@/lib/desk";
import { DeskProvider, useDesk } from "./desk";
import { Icon } from "./icons";
import { useApi } from "./ui";

const NAV = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/bills", label: "Bills", icon: "bill" },
  { href: "/payments", label: "Payments", icon: "list" },
  { href: "/approvals", label: "Approvals", icon: "check" },
  { href: "/suppliers", label: "Suppliers", icon: "store" },
];
const DEV = { href: "/advanced", label: "Advanced", icon: "tune" };
const LISTS = ["/bills", "/payments", "/suppliers"];          // screens the search box filters

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { tick, bump, q, setQ, ask, me, editMe, about } = useDesk();
  const [spin, setSpin] = useState(false);
  const m = useApi<Metrics>("/metrics", tick).data;
  const waiting = (m?.payments.pending_approval ?? 0) + (m?.escalations ?? 0);          // everything a person still has to look at
  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href) || (href === "/advanced" && (path.startsWith("/audit") || path.startsWith("/evals") || path.startsWith("/monitor"))));
  const here = [...NAV, DEV].find((n) => on(n.href))?.label ?? "Home";
  const item = (n: typeof DEV) => (
    <Link key={n.href} href={n.href} data-tour={`nav-${n.label.toLowerCase()}`} className={on(n.href) ? "on" : undefined} aria-current={on(n.href) ? "page" : undefined}>
      <Icon name={n.icon} />{n.label}
      {n.href === "/approvals" && waiting > 0 && <span className="count" aria-label={`${waiting} waiting`}>{waiting}</span>}
    </Link>
  );

  return (
    <>
      <header className="top">
        <button className="round m-only" onClick={about} aria-label="About"><Icon name="info" /></button>
        <button className="avatar m-only" onClick={editMe} aria-label="Profile">{initials(me.name)}</button>
        <span className="page d-only">{here}</span>
        <label className="search">
          <Icon name="search" />
          <input type="search" value={q} placeholder="Search" aria-label="Search bills and suppliers" autoComplete="off"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !LISTS.some((l) => path.startsWith(l))) router.push("/bills"); }} />
        </label>
        <button className={`round tip-b ${spin ? "busy" : ""}`} data-tip="Refresh" aria-label="Refresh"
          onClick={() => { bump(); setSpin(true); setTimeout(() => setSpin(false), 900); }}><Icon name="refresh" /></button>
        <button className="round add" data-tour="ask" onClick={() => ask()} aria-label="Ask the agent"><Icon name="spark" /><span className="d-only">Ask the agent</span></button>
      </header>

      <aside className="side">
        <div className="brand-row d-only"><Link href="/" className="brand"><i />Payments Desk</Link><button className="chip small" onClick={about}>About</button></div>
        <nav className="nav" aria-label="Sections">
          {NAV.map(item)}
          <div className="nav-label d-only">Developer</div>
          {item(DEV)}
        </nav>
        <button className="me d-only" onClick={editMe}>
          <span className="avatar">{initials(me.name)}</span>
          <span className="mid"><b>{me.name}</b><small>{me.role || "View profile"}</small></span>
        </button>
      </aside>

      <main><div className="pane" key={path}>{children}</div></main>
    </>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  return <DeskProvider><Frame>{children}</Frame></DeskProvider>;
}
