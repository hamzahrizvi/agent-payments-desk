"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ASKER, clock, day, DeskEvent, money, nameSays, Payment, words } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Avatar, Fail, Pill, useApi, Why, Hold } from "../ui";

export default function Approvals() {
  const { tick, bump, me, editMe } = useDesk();
  const pending = useApi<Payment[]>("/payments?status=pending_approval", tick);
  const handed = useApi<DeskEvent[]>("/escalations", tick);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Payment[]>([]);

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

  return (
    <>
      <div className="head">
        <h1>Approvals</h1>
        <button className="chip tip-l tip-b" data-tour="me" onClick={editMe} data-tip="Your name goes on every decision"><Icon name="person" />{me.name}</button>
      </div>
      <Fail error={pending.error ?? error} />

      {done.map((p) => (
        <Link key={p.id} href={`/payments/${p.id}`} className="glass tr" aria-live="polite">
          <span className={`badge ${p.status === "executed" ? "ok" : "stop"}`}><Icon name={p.status === "executed" ? "tick" : "close"} /></span>
          <span className="mid"><b>{p.payee_name}</b><small>{p.bill_id} · decided by {p.decided_by ?? me.name}</small></span>
          <Pill status={p.status} />
          <span className="amt">{money(p.amount_pence, p.currency)}</span>
        </Link>
      ))}

      {pending.data?.length === 0 && done.length === 0 && handed.data?.length === 0 && (
        <section className="glass"><p className="empty">Nothing is waiting for you.</p></section>
      )}
      <div className="grid2 stack">
        {pending.data?.map((p) => (
          <section key={p.id} className="glass" data-tour="approval">
            <div className="tr" style={{ padding: 0 }}>
              <Avatar name={p.payee_name ?? p.payee_id} tone="wait" />
              <span className="mid"><b>{p.payee_name ?? p.payee_id}</b><small>{p.bill_id} · {ASKER[p.source] ?? p.source} · {day(p.created_at)}, {clock(p.created_at)}</small></span>
              <span className="amt" style={{ fontSize: 22 }}>{money(p.amount_pence, p.currency)}</span>
            </div>
            <Why p={p} />
            <Evidence p={p} />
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
        ))}
      </div>

      {(handed.data?.length ?? 0) > 0 && (
        <section className="glass">
          <h2 data-tip="Requests the agent would not turn into a payment" tabIndex={0} style={{ width: "max-content" }} className="tip-r">Handed over by the agent</h2>
          {handed.data?.map((e) => {
            const a = (e.payload.args ?? {}) as { reason?: string; summary?: string; bill_id?: string };
            return (
              <div key={e.id} className="tr handed">
                <span className="badge wait"><Icon name="person" /></span>
                <span className="mid"><b>{words(a.reason ?? "other")}{a.bill_id ? ` · ${a.bill_id}` : ""}</b><small style={{ whiteSpace: "normal" }}>{a.summary}</small></span>
                <span className="c">{day(e.ts)}, {clock(e.ts)}</span>
                <button className="btn glassy small" onClick={() => close(e)}>Dealt with</button>
              </div>
            );
          })}
        </section>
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
