"use client";

import { day, money, Payee } from "@/lib/desk";
import { useDesk } from "../desk";
import { Avatar, Fail, useApi, usePager } from "../ui";

const COLS = "36px minmax(0, 2fr) minmax(0, 1.2fr) 90px 80px 80px 110px 90px";

export default function Suppliers() {
  const { tick, q } = useDesk();
  const { data, error } = useApi<Payee[]>("/payees", tick);
  const found = (data ?? []).filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(q.trim().toLowerCase()));
  const { rows, pager } = usePager(found);

  return (
    <>
      <div className="head">
        <h1>Suppliers</h1>
        <span className="chip tip-l tip-b" data-tip="Only people can add or change a supplier. The agent has no tool for it." tabIndex={0}>Agent: read only</span>
      </div>
      <Fail error={error} />
      <section className="glass" data-tour="list">
        <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
          <span /><span>Supplier</span><span>Bank on record</span><span>Status</span><span className="r">Open bills</span><span className="r">Paid</span><span className="r">Total paid</span><span className="r">Last paid</span>
        </div>
        {rows.map((s, i) => (
          <div key={s.id} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties}>
            <Avatar name={s.name} />
            <span className="mid"><b>{s.name}</b><small>{s.id} · {s.paid_count} paid · {money(s.paid_pence)}</small></span>
            <span className="c mono">{s.sort_code} · ••••{s.account_number.slice(-4)}</span>
            <span className="d-only"><span className={`pill ${s.active ? "ok" : "stop"}`}>{s.active ? "Active" : "Off"}</span></span>
            <span className="c r">{s.open_bills}</span>
            <span className="c r">{s.paid_count}</span>
            <span className="amt">{money(s.paid_pence)}</span>
            <span className="c r">{s.last_paid ? day(s.last_paid) : "Never"}</span>
          </div>
        ))}
        {data && found.length === 0 && <p className="empty">Nothing matches “{q}”.</p>}
        {pager}
      </section>
    </>
  );
}
