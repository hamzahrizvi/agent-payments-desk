"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { api, ASKER, Bank, Bill, billState, Metrics, money, Payment, STATUS } from "@/lib/desk";
import { useDesk } from "./desk";
import { Icon } from "./icons";
import { Avatar, Count, Fail, Pill, useApi } from "./ui";

// The time of day is only known in the browser, so the first paint uses a neutral greeting.
const never = () => () => {};
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };
const today = () => new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

export default function Home() {
  const { tick, bump, ask, me, bank: openBank } = useDesk();
  const hello = useSyncExternalStore(never, greeting, () => "Hello");
  const date = useSyncExternalStore(never, today, () => "");
  const metrics = useApi<Metrics>("/metrics", tick);
  const payments = useApi<Payment[]>("/payments", tick);
  const bills = useApi<Bill[]>("/bills", tick);
  const bank = useApi<Bank>("/bank", tick).data;
  const [dismissed, setDismissed] = useState(false);

  const m = metrics.data;
  const waiting = (payments.data ?? []).filter((p) => p.status === "pending_approval");
  // Bills nobody has asked the desk to pay yet: the "To pay" list on Bills. Ones waiting, stopped or rejected are not in it.
  const due = (bills.data ?? []).filter((b) => billState(b) === "unpaid" && b.currency === "GBP").reduce((sum, b) => sum + b.amount_pence, 0);
  // With a bank connected its own figure is the one that counts. Null while it is being asked, or when it does not answer.
  const balance = !m ? null : !m.bank ? m.balance_pence : bank?.available_pence ?? null;
  const handed = m?.escalations ?? 0;
  const short = !!m && balance !== null && due > balance;
  const top = Math.max(1, ...(m?.spend ?? []).map((s) => s.pence));

  return (
    <>
      <div className="head"><h1>{hello}, {me.name.split(" ")[0]}</h1></div>
      <p className="sub">{date}{m && ` · ${m.account_name}`}</p>
      <Fail error={metrics.error} />

      <div className="dash">
        <section className="hero" data-tour="balance">
          {m?.bank && bank?.error ? <span className="pill alert">Bank not answering</span> : waiting.length > 0 ? <span className="pill alert">{waiting.length} to approve</span> : handed > 0 ? <span className="pill alert">{handed} to look at</span> : m && <span className="pill live">All clear</span>}
          <div className="label">Available · GBP</div>
          <div className="balance">{balance !== null ? <Count pence={balance} /> : bank?.error ? "No answer" : "£…"}</div>
          <button className="acct-line" onClick={openBank}><Icon name="bank" />{!m ? "…" : !m.bank ? "Connect a bank" : bank?.error ? `${m.bank}: reconnect` : m.bank}<Icon name="chevron" /></button>
          <Link className="acct-line dim" href="/bills"><Icon name="bill" />{money(due)} in bills not requested yet</Link>
          <div className="actions">
            <button className="action" onClick={() => ask()}><span><Icon name="spark" /></span>Ask the agent</button>
            <Link className="action" href="/approvals"><span><Icon name="check" /></span>Approve</Link>
            <Link className="action" href="/bills"><span><Icon name="bill" /></span>Bills</Link>
            <Link className="action" href="/suppliers"><span><Icon name="store" /></span>Suppliers</Link>
          </div>
        </section>

        <section className="glass" data-tour="needs">
          <h2>Needs approval<Link className="chip small right" href="/approvals">See all</Link></h2>
          {waiting.slice(0, 3).map((p, i) => (
            <Link key={p.id} href="/approvals" className="tr" style={{ "--i": i } as React.CSSProperties}>
              <Avatar name={p.payee_name ?? p.payee_id} tone="wait" />
              <span className="mid"><b>{p.payee_name ?? p.payee_id}</b><small>{p.bill_id} · {p.reasons.length} {p.reasons.length === 1 ? "reason" : "reasons"}</small></span>
              <span className="amt">{money(p.amount_pence, p.currency)}</span>
            </Link>
          ))}
          {handed > 0 && (
            <Link href="/approvals" className="tr">
              <span className="badge wait"><Icon name="person" /></span>
              <span className="mid"><b>Handed over by the agent</b><small>{handed} to look at</small></span>
              <Icon name="chevron" className="chev" />
            </Link>
          )}
          {payments.data && m && waiting.length === 0 && handed === 0 && <p className="empty">Nothing is waiting for you.</p>}
        </section>

        {m?.paused.on && (
          <section className="glass warn notice wide">
            <div className="nrow">
              <span className="badge wait"><Icon name="pause" /></span>
              <div className="txt"><b>Automatic payments are paused</b><p>Every request waits for a person. Paused by {m.paused.by}.</p></div>
              <div className="two"><button className="btn white" onClick={() => api("/pause", { on: false, by: me.name }).then(bump)}>Resume</button></div>
            </div>
          </section>
        )}
        {Object.entries(m?.agents_off ?? {}).map(([agent, by]) => (
          <section key={agent} className="glass warn notice wide">
            <div className="nrow">
              <span className="badge stop"><Icon name="block" /></span>
              <div className="txt"><b>{ASKER[agent] ?? agent} is switched off</b><p>Everything it asks for is stopped and logged. Switched off by {by}.</p></div>
              <div className="two"><button className="btn white" onClick={() => api(`/agents/${agent}`, { on: true, by: me.name }).then(bump)}>Switch on</button></div>
            </div>
          </section>
        ))}

        {short && !dismissed && !m.paused.on && (
          <section className="glass bad notice wide">
            <div className="nrow">
              <span className="badge stop"><Icon name="warning" /></span>
              <div className="txt"><b>Balance is lower than the bills still to pay</b><p>{money(due)} to pay, {money(balance ?? 0)} available.</p></div>
              <div className="two">
                <button className="btn glassy" onClick={() => setDismissed(true)}>Dismiss</button>
                <Link className="btn white" href="/bills">See bills</Link>
              </div>
            </div>
          </section>
        )}

        <section className="glass">
          <h2>Recent activity<Link className="chip small right" href="/payments">See all</Link></h2>
          <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
            <span /><span>Supplier</span><span>Bill</span><span>State</span><span className="r">Amount</span>
          </div>
          {(payments.data ?? []).slice(0, 4).map((p, i) => (
            <Link key={p.id} href={`/payments/${p.id}`} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties}>
              <Avatar name={p.payee_name ?? p.payee_id} tone={STATUS[p.status]?.tone} />
              <span className="mid"><b>{p.payee_name ?? p.payee_id}</b><small>{p.bill_id} · {STATUS[p.status]?.label ?? p.status}</small></span>
              <span className="c mono">{p.bill_id}</span>
              <span className="d-only"><Pill status={p.status} /></span>
              <span className="amt">{money(p.amount_pence, p.currency)}</span>
            </Link>
          ))}
          {payments.data?.length === 0 && (
            <p className="empty">No requests yet. <button className="chip small" onClick={() => ask()}>Ask the agent</button></p>
          )}
        </section>

        <section className="glass">
          <h2>Paid by supplier<span className="right dim" style={{ fontSize: 13, fontWeight: 400 }}>All time</span></h2>
          <div className="bars">
            {(m?.spend ?? []).map((s) => (
              <div key={s.name}>
                <p><span>{s.name}</span><b>{money(s.pence)}</b></p>
                <i style={{ "--w": `${Math.round((s.pence / top) * 100)}%` } as React.CSSProperties} />
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

const COLS = "36px minmax(0, 1fr) 96px 130px 104px";
