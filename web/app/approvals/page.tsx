"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ASKER, clock, day, DeskEvent, money, nameSays, Payment, words } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Avatar, Fail, Hold, useApi, useGlide, Why } from "../ui";

export default function Approvals() {
  const { tick, bump, me, editMe } = useDesk();
  const pending = useApi<Payment[]>("/payments?status=pending_approval", tick);
  const handed = useApi<DeskEvent[]>("/escalations", tick);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Payment[]>([]);
  const [chosen, setChosen] = useState("");          // "p25" for a payment, "e131" for something the agent handed over
  const list = useGlide<HTMLElement>();

  async function decide(p: Payment, action: "approve" | "reject") {
    setBusy(p.id);
    setError(null);
    try {
      const out = await api<Payment>(`/payments/${p.id}/${action}`, { by: me.name, note: notes[p.id] ?? "" });
      if (out.status === "pending_approval" && out.first_approved_by && !p.first_approved_by) setNotes((n) => ({ ...n, [p.id]: "" }));
      else if (out.status === "pending_approval") setError(`Something changed while ${p.bill_id} waited. Read the new reason, then decide again.`);
      else setDone((d) => [out, ...d].slice(0, 3));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
    bump();
  }

  async function close(e: DeskEvent) {
    setError(null);
    await api(`/escalations/${e.id}/close`, { by: me.name }).catch((x: Error) => setError(x.message));
    bump();
  }
  const same = (a: string, b: string) => a.trim().split(/\s+/).join(" ").toLowerCase() === b.trim().split(/\s+/).join(" ").toLowerCase();
  const mine = (p: Payment) => !!p.first_approved_by && same(p.first_approved_by, me.name);
  const mustSay = (p: Payment) => p.reasons.some((r) => r.rule === "bank_details") && !(notes[p.id] ?? "").trim();

  // One thing at a time: the list on the left, the chosen one beside it. With nothing chosen, or once it is dealt with, the first in the list.
  const waiting = pending.data ?? [], asks = handed.data ?? [];
  const p = waiting.find((x) => `p${x.id}` === chosen) ?? (asks.some((e) => `e${e.id}` === chosen) ? undefined : waiting[0]);
  const ask = p ? undefined : asks.find((e) => `e${e.id}` === chosen) ?? asks[0];
  const gbp = waiting.every((x) => x.currency === "GBP") ? ` · ${money(waiting.reduce((s, x) => s + x.amount_pence, 0))} to release` : "";
  const summary = !waiting.length && !asks.length ? "Nothing waiting"
    : [waiting.length ? `${waiting.length} waiting${gbp}` : "", asks.length ? `${asks.length} to look at` : ""].filter(Boolean).join(" · ");
  const asked = (e: DeskEvent) => (e.payload.args ?? {}) as { reason?: string; summary?: string; bill_id?: string };
  function pick(key: string) {
    setChosen(key);
    // on a phone the detail sits under the list, so bring it into view
    if (innerWidth < 600) requestAnimationFrame(() => document.querySelector(".detail")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <>
      <div className="head">
        <div className="title">
          <h1>Approvals</h1>
          {pending.data && <p className="sub">{summary}</p>}
        </div>
        <button className="btn small glassy fold tip-l tip-b" data-tour="me" onClick={editMe} aria-label={`Deciding as ${me.name}`} data-tip="Your name goes on every decision"><Icon name="person" /><span>{me.name}</span></button>
      </div>
      <Fail error={pending.error ?? error} />

      {pending.data && handed.data && waiting.length + asks.length + done.length === 0 && (
        <section className="glass"><p className="empty">Nothing is waiting for you.</p></section>
      )}
      {waiting.length + asks.length + done.length > 0 && (
        <div className="inbox">
          <nav className="glass inbox-list" aria-label="Waiting for a person" ref={list}>
            <i className="glide" />
            {waiting.length > 0 && <div className="micro">To approve</div>}
            {waiting.map((x, i) => (
              <button key={x.id} className={`tr ${x === p ? "on" : ""}`} aria-current={x === p} style={{ "--i": i } as React.CSSProperties} onClick={() => pick(`p${x.id}`)}>
                <Avatar name={x.payee_name ?? x.payee_id} tone="wait" />
                <span className="mid"><b>{x.payee_name ?? x.payee_id}</b><small>{money(x.amount_pence, x.currency)} · {x.bill_id}{x.first_approved_by && " · 1 of 2"}</small></span>
              </button>
            ))}
            {asks.length > 0 && <div className="micro tip-r" tabIndex={0} data-tip="Requests the agent would not turn into a payment">Handed over</div>}
            {asks.map((e) => (
              <button key={e.id} className={`tr ${e === ask ? "on" : ""}`} aria-current={e === ask} onClick={() => pick(`e${e.id}`)}>
                <span className="badge wait"><Icon name="person" /></span>
                <span className="mid"><b>{words(asked(e).reason ?? "other")}</b><small>{asked(e).bill_id ?? "No bill"} · {day(e.ts)}, {clock(e.ts)}</small></span>
              </button>
            ))}
            {done.length > 0 && <div className="micro" aria-live="polite">Just decided</div>}
            {done.map((x) => (
              <Link key={x.id} href={`/payments/${x.id}`} className="tr">
                <span className={`badge ${x.status === "executed" ? "ok" : "stop"}`}><Icon name={x.status === "executed" ? "tick" : "close"} /></span>
                <span className="mid"><b>{x.payee_name}</b><small>{money(x.amount_pence, x.currency)} · {x.status === "executed" ? "Paid" : "Rejected"} by {x.decided_by ?? me.name}</small></span>
              </Link>
            ))}
          </nav>

          {p && (
            <section key={p.id} className="glass detail" data-tour="approval">
              <div className="tr" style={{ padding: 0 }}>
                <Avatar name={p.payee_name ?? p.payee_id} tone="wait" />
                <span className="mid"><b>{p.payee_name ?? p.payee_id}</b><small>{p.bill_id} · {ASKER[p.source] ?? p.source} · {day(p.created_at)}, {clock(p.created_at)}</small></span>
                <span className="amt" style={{ fontSize: 22 }}>{money(p.amount_pence, p.currency)}</span>
              </div>
              <div className="detail-body">
                <Why p={p} />
                <Evidence p={p} />
              </div>
              <label className="sr" htmlFor={`note-${p.id}`}>Note for {p.bill_id}</label>
              <input id={`note-${p.id}`} className="field" style={{ marginTop: 12 }} maxLength={300} placeholder={p.reasons.some((r) => r.rule === "bank_details") ? "How did you confirm the new details?" : "What you checked (optional)"}
                value={notes[p.id] ?? ""} onChange={(e) => setNotes({ ...notes, [p.id]: e.target.value })} />
              <div data-tour="decide" style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                {mine(p)
                  ? <button className="btn white tip-r" onClick={editMe} data-tip="You gave the first approval. Switch to the second person to finish it.">Second person</button>
                  : p.two_people && !p.first_approved_by
                    ? <button className={`btn white prog ${busy === p.id ? "going" : ""}`} disabled={busy === p.id || mustSay(p)} onClick={() => decide(p, "approve")}>Approve, 1 of 2</button>
                    : <Hold className={`white prog ${busy === p.id ? "going" : ""}`} disabled={busy === p.id || mustSay(p)} onDone={() => decide(p, "approve")}>Hold to pay {money(p.amount_pence, p.currency)}</Hold>}
                <button className="btn glassy" disabled={busy === p.id} onClick={() => decide(p, "reject")}>Reject</button>
                <Link className="round small tip-l" style={{ marginLeft: "auto", alignSelf: "center" }} href={`/payments/${p.id}`} aria-label="Every step" data-tip="Every step"><Icon name="chevron" /></Link>
              </div>
            </section>
          )}
          {ask && (
            <section key={ask.id} className="glass detail">
              <div className="tr" style={{ padding: 0 }}>
                <span className="badge wait"><Icon name="person" /></span>
                <span className="mid"><b>{words(asked(ask).reason ?? "other")}{asked(ask).bill_id ? ` · ${asked(ask).bill_id}` : ""}</b><small>Handed over by the agent · {day(ask.ts)}, {clock(ask.ts)}</small></span>
              </div>
              <div className="detail-body"><p style={{ margin: "10px 0 0" }}>{asked(ask).summary}</p></div>
              <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                <button className="btn white" onClick={() => close(ask)}>Dealt with</button>
              </div>
            </section>
          )}
          {!p && !ask && <section className="glass detail"><p className="empty">Nothing is waiting for you.</p></section>}
        </div>
      )}
    </>
  );
}

/** The facts beside the decision: is this a usual amount, and whose account does the money go to. */
function Evidence({ p }: { p: Payment }) {
  const e = p.evidence;
  if (!e) return null;
  const changed = e.invoice_account_number !== e.account_number || e.invoice_sort_code !== e.sort_code;
  return (
    <div className="evidence">
      {p.two_people && <div className="kv"><span>Approvals</span><b className={p.first_approved_by ? "" : "odd"}>{p.first_approved_by ? `1 of 2 · ${p.first_approved_by}` : "0 of 2 · two people needed"}</b></div>}
      <div className="kv"><span>Usually paid</span><b>{e.n === 0 ? "Never paid before" : `${money(e.low ?? 0)} to ${money(e.high ?? 0)} · ${e.n} ${e.n === 1 ? "payment" : "payments"}`}</b></div>
      {e.account_number && <div className="kv"><span>{changed ? "Will pay, on record" : "Will pay"}</span><b><code>{e.sort_code} · {e.account_number}</code></b></div>}
      {changed && e.invoice_account_number && <div className="kv"><span>Invoice asks for</span><b className="odd"><code>{e.invoice_sort_code} · {e.invoice_account_number}</code></b></div>}
      {e.name_check && (
        <div className="kv">
          <span className="tip-r" tabIndex={0} data-tip="Whose name the account is held in. Simulated from an invented register, modelled on the UK's Confirmation of Payee.">Name check, simulated</span>
          <b className={e.name_check.result === "match" ? "" : "odd"}>{nameSays(e.name_check)}{e.invoice_name_check && ` · invoice account: ${nameSays(e.invoice_name_check).toLowerCase()}`}</b>
        </div>
      )}
    </div>
  );
}
