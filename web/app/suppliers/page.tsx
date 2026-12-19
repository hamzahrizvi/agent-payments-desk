"use client";

import { day, money, NAME_CHECK, nameSays, Payee } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Avatar, Fail, State, useApi, usePager } from "../ui";

const COLS = "36px minmax(0, 1.5fr) 176px 92px 56px 76px 56px 104px 84px";

export default function Suppliers() {
  const { tick, q } = useDesk();
  const { data, error } = useApi<Payee[]>("/payees", tick);
  const found = (data ?? []).filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(q.trim().toLowerCase()));
  const { rows, pager } = usePager(found);

  return (
    <>
      <div className="head">
        <div className="title">
          <h1>Suppliers</h1>
          {data && <p className="sub">{data.length} on record · {money(data.reduce((s, x) => s + x.paid_pence, 0))} paid</p>}
        </div>
        <span className="btn small glassy fold tip-l tip-b" data-tip="Only people can add or change a supplier. The agent has no tool for it." tabIndex={0}><Icon name="shield" /><span>Agent: read only</span></span>
      </div>
      <Fail error={error} />
      <section className="glass" data-tour="list">
        <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
          <span /><span>Supplier</span><span>Bank on record</span><span className="tip-b" tabIndex={0} data-tip="Whose name each account is held in. Simulated, modelled on Confirmation of Payee.">Name check</span><span>Status</span><span className="r">Open bills</span><span className="r">Paid</span><span className="r">Total paid</span><span className="r">Last paid</span>
        </div>
        {rows.map((s, i) => (
          <div key={s.id} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties}>
            <Avatar name={s.name} />
            <span className="mid"><b>{s.name}</b><small>{s.id} · {s.paid_count} paid · {money(s.paid_pence)}</small></span>
            <span className="c mono">{s.sort_code} · ••••{s.account_number.slice(-4)}</span>
            <span className="d-only"><State icon={NAME_CHECK[s.name_check.result].icon} tone={NAME_CHECK[s.name_check.result].tone} says={`Name check, simulated: ${nameSays(s.name_check).toLowerCase()}`} /></span>
            <span className="d-only"><State icon={s.active ? "check" : "block"} tone={s.active ? "ok" : "stop"} says={s.active ? "Active" : "Switched off"} /></span>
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
