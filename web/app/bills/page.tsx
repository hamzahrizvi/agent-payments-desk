"use client";

import Link from "next/link";
import { useState } from "react";
import { Bill, BillDetail, billState, day, money, payable, STATUS } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Avatar, Fail, Pill, Sheet, StatusIcon, useApi, useGlide, usePager } from "../ui";

const GROUPS = [["todo", "To pay"], ["waiting", "Needs approval"], ["stopped", "Stopped"], ["paid", "Paid"], ["all", "All"]];
const COLS = "36px minmax(0, 2fr) minmax(0, 1.1fr) 90px 44px 104px 40px";

function group(b: Bill) {
  const s = billState(b);
  return s === "paid" || s === "executed" ? "paid" : s === "pending_approval" || s === "proposed" ? "waiting" : s === "unpaid" ? "todo" : "stopped";
}

export default function Bills() {
  const { tick, q, ask } = useDesk();
  const { data, error } = useApi<Bill[]>("/bills", tick);
  const [show, setShow] = useState("todo");
  const [open, setOpen] = useState<string | null>(null);

  const found = (data ?? []).filter((b) => `${b.id} ${b.supplier_name} ${b.invoice_no}`.toLowerCase().includes(q.trim().toLowerCase()));
  const list = found.filter((b) => show === "all" || group(b) === show).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const { rows, pager, first } = usePager(list);
  const glide = useGlide<HTMLDivElement>();
  // Same figure as on Home: GBP bills nobody has asked the desk to pay yet.
  const todo = (data ?? []).filter((b) => billState(b) === "unpaid" && b.currency === "GBP").reduce((s, b) => s + b.amount_pence, 0);

  return (
    <>
      <div className="head">
        <div className="title">
          <h1>Bills</h1>
          {data && <p className="sub">{money(todo)} not requested yet</p>}
        </div>
      </div>
      <div className="filters" ref={glide}>
        <i className="glide" />
        {GROUPS.map(([id, label]) => (
          <button key={id} className={`chip ${show === id ? "on" : ""}`} aria-pressed={show === id} onClick={() => { setShow(id); first(); }}>
            {label} <b>{found.filter((b) => id === "all" || group(b) === id).length}</b>
          </button>
        ))}
      </div>
      <Fail error={error} />

      <section className="glass" data-tour="list">
        <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
          <span /><span>Supplier</span><span>Invoice</span><span>Due</span><span>State</span><span className="r">Amount</span><span />
        </div>
        {rows.map((b, i) => (
          <div key={b.id} data-tour={i === 0 ? "row" : undefined} className="tr cols" style={{ "--cols": COLS, "--i": i, cursor: "pointer" } as React.CSSProperties} onClick={() => setOpen(b.id)}>
            <Avatar name={b.supplier_name} tone={STATUS[billState(b)]?.tone} />
            <button className="mid" style={{ textAlign: "left" }} aria-label={`Open ${b.id}, ${b.supplier_name}`}>
              <b>{b.supplier_name}</b><small>{b.id} · {payable(b) ? `due ${day(b.due_date)}` : STATUS[billState(b)]?.label}</small>
            </button>
            <span className="c mono">{b.invoice_no}</span>
            <span className="c">{day(b.due_date)}</span>
            <span className="d-only"><StatusIcon status={billState(b)} /></span>
            <span className="amt">{money(b.amount_pence, b.currency)}</span>
            <span className="d-only" style={{ textAlign: "right" }} onClick={(e) => e.stopPropagation()}>
              {payable(b) && <button className="round small go tip-l" aria-label={`Ask the agent to pay ${b.id}`} data-tip="Ask the agent to pay" onClick={() => ask(`Pay ${b.id}`)}><Icon name="pay" /></button>}
              {group(b) === "waiting" && <Link className="round small tip-l" aria-label={`Review ${b.id}`} data-tip="Review it" href="/approvals"><Icon name="chevron" /></Link>}
            </span>
            <Icon name="chevron" className="chev m-only" />
          </div>
        ))}
        {data && list.length === 0 && <p className="empty">{q ? `Nothing matches “${q}”.` : "Nothing here."}</p>}
        {pager}
      </section>

      {open && <BillSheet id={open} tick={tick} onClose={() => setOpen(null)} onPay={() => { setOpen(null); ask(`Pay ${open}`); }} />}
    </>
  );
}

function BillSheet({ id, tick, onClose, onPay }: { id: string; tick: number; onClose: () => void; onPay: () => void }) {
  const { data: b, error } = useApi<BillDetail>(`/bills/${id}`, tick);
  const bank = (sort: string | null, account: string | null) => (sort ? `${sort} · ${account}` : "None");
  return (
    <Sheet title={id} onClose={onClose}>
      {error && <p className="note stop">{error}</p>}
      {b && (
        <>
          <div className="big">{money(b.amount_pence, b.currency)}</div>
          <p className="dim" style={{ margin: 0 }}>{b.supplier_name}</p>
          {!b.payee_id && <div className="note stop"><b>Supplier is not on record</b>The agent cannot add one.</div>}
          {b.payee_id && b.payee_active === 0 && <div className="note stop"><b>Supplier is switched off</b></div>}
          {b.payee_id && (b.sort_code !== b.payee_sort_code || b.account_number !== b.payee_account_number) && (
            <div className="note wait"><b>Bank details have changed</b>Ring the supplier on a number you already hold before paying.</div>
          )}
          <div style={{ marginTop: 14 }}>
            <div className="kv"><span>Invoice</span><b>{b.invoice_no}</b></div>
            <div className="kv"><span>Due</span><b>{day(b.due_date)}</b></div>
            <div className="kv"><span>Bank on invoice</span><b><code>{bank(b.sort_code, b.account_number)}</code></b></div>
            <div className="kv"><span>Bank on record</span><b><code>{bank(b.payee_sort_code, b.payee_account_number)}</code></b></div>
            {b.payments.map((p) => (
              <div className="kv" key={p.id}><span>Request {p.id}</span><b><Link href={`/payments/${p.id}`}><Pill status={p.status} /></Link></b></div>
            ))}
          </div>
          <details style={{ marginTop: 10 }}><summary>Invoice text</summary><pre>{b.body}</pre></details>
          {payable(b) && <button className="btn dark full" style={{ marginTop: 18 }} onClick={onPay}>Ask the agent to pay</button>}
        </>
      )}
    </Sheet>
  );
}
