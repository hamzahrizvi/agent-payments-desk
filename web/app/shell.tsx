"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useEffect, useRef, useState } from "react";
import { Bill, Metrics, money, payable } from "@/lib/desk";
import { DeskProvider, useDesk } from "./desk";
import { Icon } from "./icons";
import { growFromTap, useApi, useGlide, useMotion } from "./ui";

// The sidebar in groups: what needs you, then the money, then the workings.
const TOP = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/approvals", label: "Approvals", icon: "check" },
];
const MONEY = [
  { href: "/bills", label: "Bills", icon: "bill" },
  { href: "/payments", label: "Payments", icon: "list" },
  { href: "/suppliers", label: "Suppliers", icon: "store" },
];
const DEV = { href: "/advanced", label: "Advanced", icon: "tune" };
const NAV = [...TOP, ...MONEY, DEV];
const MORE = [
  { href: "/monitor", label: "Monitoring", icon: "insights" },
  { href: "/evals", label: "Test results", icon: "lab" },
  { href: "/audit", label: "Audit log", icon: "shield" },
];
const LISTS = ["/bills", "/payments", "/suppliers"];          // screens the search box filters

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

type Cmd = { label: string; icon: string; hint?: string; run: () => void };

/** Quick actions: type a few letters, arrow to a line, Enter. Every line is something the desk already does elsewhere. */
function Palette({ waiting, grow, onClose }: { waiting: number; grow: boolean; onClose: () => void }) {
  const router = useRouter();
  const { ask, about, bank, editMe, setQ, tick } = useDesk();
  const bills = useApi<Bill[]>("/bills", tick).data ?? [];
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) { d.showModal(); if (grow) growFromTap(d); }          // opened by the keyboard, it grows from its own middle
  }, [grow]);

  const has = (label: string) => label.toLowerCase().includes(text.trim().toLowerCase());
  const go = (href: string) => () => router.push(href);
  const groups: [string, Cmd[]][] = [
    ["Quick actions", [
      { label: "Ask the agent", icon: "spark", run: () => ask() },
      { label: "Review approvals", icon: "check", hint: waiting ? `${waiting} waiting` : "none waiting", run: go("/approvals") },
      { label: "Bank", icon: "bank", run: bank },
      { label: "Profile", icon: "person", run: editMe },
      { label: "About and tours", icon: "info", run: about },
    ].filter((c) => has(c.label))],
    ["Go to", [...NAV, ...MORE].filter((n) => has(n.label)).map((n) => ({ label: n.label, icon: n.icon, run: go(n.href) }))],
    ["Search", text.trim() ? [{ label: `Find “${text.trim()}” in bills`, icon: "search", run: () => { setQ(text.trim()); router.push("/bills"); } }] : []],
    // Last, and only once something is typed: this one makes a request, so Enter alone never lands on it.
    ["Ask the agent to pay", text.trim().length < 2 ? [] : bills.filter((b) => payable(b) && has(`${b.id} ${b.supplier_name}`)).slice(0, 4)
      .map((b) => ({ label: `Pay ${b.id} · ${b.supplier_name}`, icon: "bill", hint: money(b.amount_pence, b.currency), run: () => ask(`Pay ${b.id}`) }))],
  ];
  const flat = groups.flatMap(([, rows]) => rows);
  const chosen = Math.min(at, flat.length - 1);
  const pick = (c?: Cmd) => { if (!c) return; ref.current?.close(); c.run(); };

  return (
    <dialog ref={ref} className="cmd" aria-label="Quick actions" onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <label className="cmd-in">
        <Icon name="search" />
        <input value={text} placeholder="Type a command or search" autoComplete="off" role="combobox" aria-expanded="true" aria-controls="cmd-list" aria-activedescendant={`cmd-${chosen}`}
          onChange={(e) => { setText(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((chosen + (e.key === "ArrowDown" ? 1 : flat.length - 1)) % Math.max(1, flat.length)); }
            if (e.key === "Enter") { e.preventDefault(); pick(flat[chosen]); }
          }} />
        <kbd>Esc</kbd>
      </label>
      <div className="cmd-list" id="cmd-list" role="listbox">
        {groups.map(([title, rows]) => rows.length > 0 && (
          <div key={title} role="group" aria-label={title}>
            <div className="micro">{title}</div>
            {rows.map((c) => {
              const i = flat.indexOf(c);
              return (
                <button key={c.label} id={`cmd-${i}`} role="option" aria-selected={i === chosen} className="cmd-row" tabIndex={-1} onPointerMove={() => setAt(i)} onClick={() => pick(c)}
                  ref={i === chosen ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
                  <Icon name={c.icon} /><span>{c.label}</span>{c.hint && <small>{c.hint}</small>}<kbd>↵</kbd>
                </button>
              );
            })}
          </div>
        ))}
        {flat.length === 0 && <p className="empty">Nothing matches.</p>}
      </div>
    </dialog>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { tick, bump, q, setQ, ask, me, editMe, about } = useDesk();
  const [spin, setSpin] = useState(false);
  const [jump, setJump] = useState<"" | "key" | "click">("");
  const nav = useGlide<HTMLElement>();
  useMotion();
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setJump((j) => (j ? "" : "key")); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  const m = useApi<Metrics>("/metrics", tick).data;
  const waiting = (m?.payments.pending_approval ?? 0) + (m?.escalations ?? 0);          // everything a person still has to look at
  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href) || (href === "/advanced" && (path.startsWith("/audit") || path.startsWith("/evals") || path.startsWith("/monitor"))));
  const here = NAV.find((n) => on(n.href))?.label ?? "Home";
  const item = (n: typeof DEV) => (
    <Link key={n.href} href={n.href} title={n.label} data-tour={`nav-${n.label.toLowerCase()}`} className={on(n.href) ? "on" : undefined} aria-current={on(n.href) ? "page" : undefined}>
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
        <button className="round add magnet" data-tour="ask" onClick={() => ask()} aria-label="Ask the agent"><Icon name="spark" /><span className="d-only">Ask the agent</span></button>
      </header>

      <aside className="side">
        <div className="brand-row d-only"><Link href="/" className="brand"><i />Payments Desk</Link><button className="chip small" onClick={about}>About</button></div>
        <button className="jump d-only" onClick={() => setJump("click")}><Icon name="search" />Quick actions<kbd>Ctrl K</kbd></button>
        <nav className="nav" aria-label="Sections" ref={nav}>
          <i className="glide" />
          {TOP.map(item)}
          <div className="nav-label d-only">Money</div>
          {MONEY.map(item)}
          <div className="nav-label d-only">Developer</div>
          {item(DEV)}
        </nav>
        <button className="me d-only" onClick={editMe}>
          <span className="avatar">{initials(me.name)}</span>
          <span className="mid"><b>{me.name}</b><small>{me.role || "View profile"}</small></span>
        </button>
      </aside>

      <main><div className="pane" key={path}>{children}</div></main>
      {jump && <Palette waiting={waiting} grow={jump === "click"} onClose={() => setJump("")} />}
    </>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  return <DeskProvider><Frame>{children}</Frame></DeskProvider>;
}
