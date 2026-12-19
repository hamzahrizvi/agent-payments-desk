"use client";

import Link from "next/link";
import { useState } from "react";
import { ASKER, clock, day, money, Payment, STATUS } from "@/lib/desk";
import { useDesk } from "../desk";
import { Avatar, Fail, StatusIcon, useApi, useGlide, usePager } from "../ui";

const GROUPS: [string, string, string[]][] = [
  ["all", "All", []], ["paid", "Paid", ["executed"]], ["waiting", "Needs approval", ["pending_approval", "proposed"]], ["stopped", "Stopped", ["blocked", "rejected", "failed"]],
];
const COLS = "36px minmax(0, 1fr) 104px 110px 150px 44px 104px 20px";

export default function Payments() {
  const { tick, q, ask } = useDesk();
  const { data, error } = useApi<Payment[]>("/payments", tick);
  const [show, setShow] = useState("all");

  const found = (data ?? []).filter((p) => `${p.bill_id} ${p.payee_name} ${p.payee_id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const inGroup = (p: Payment, id: string) => id === "all" || GROUPS.find((g) => g[0] === id)![2].includes(p.status);
  const { rows, pager, first } = usePager(found.filter((p) => inGroup(p, show)));
  const glide = useGlide<HTMLDivElement>();
  const paid = (data ?? []).filter((p) => p.status === "executed" && p.currency === "GBP").reduce((s, p) => s + p.amount_pence, 0);

  return (
    <>
      <div className="head">
        <div className="title">
          <h1>Payments</h1>
          {data && <p className="sub">{money(paid)} paid · {data.filter((p) => inGroup(p, "stopped")).length} stopped</p>}
        </div>
      </div>
      <div className="filters" ref={glide}>
        <i className="glide" />
        {GROUPS.map(([id, label]) => (
          <button key={id} className={`chip ${show === id ? "on" : ""}`} aria-pressed={show === id} onClick={() => { setShow(id); first(); }}>
            {label} <b>{found.filter((p) => inGroup(p, id)).length}</b>
          </button>
        ))}
      </div>
      <Fail error={error} />

      <section className="glass" data-tour="list">
        <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
          <span /><span>Supplier</span><span>Bill</span><span>Asked by</span><span>When</span><span>State</span><span className="r">Amount</span><span />
        </div>
        {rows.map((p, i) => (
          <Link key={p.id} href={`/payments/${p.id}`} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties}>
            <Avatar name={p.payee_name ?? p.payee_id} tone={STATUS[p.status]?.tone} />
            <span className="mid"><b>{p.payee_name ?? p.payee_id}</b><small>{p.bill_id} · {STATUS[p.status]?.label ?? p.status}</small></span>
            <span className="c mono">{p.bill_id}</span>
            <span className="c">{ASKER[p.source] ?? p.source}</span>
            <span className="c">{day(p.created_at)}, {clock(p.created_at)}</span>
            <span className="d-only"><StatusIcon status={p.status} /></span>
            <span className="amt">{money(p.amount_pence, p.currency)}</span>
            <span className="c">›</span>
          </Link>
        ))}
        {data && rows.length === 0 && (
          <p className="empty">{q ? `Nothing matches “${q}”.` : <>No requests yet. <button className="chip small" onClick={() => ask()}>Ask the agent</button></>}</p>
        )}
        {pager}
      </section>
    </>
  );
}
