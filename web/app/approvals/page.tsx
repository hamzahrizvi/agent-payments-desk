"use client";

import Link from "next/link";
import { useState } from "react";
import { api, DeskEvent, money, Payment, when } from "@/lib/desk";
import { Chip, Problem, useApi, Why } from "../ui";

export default function Approvals() {
  const [refresh, setRefresh] = useState(0);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Payment[]>([]);

  const pending = useApi<Payment[]>("/payments?status=pending_approval", refresh);
  const handed = useApi<DeskEvent[]>("/escalations", refresh);

  async function decide(p: Payment, action: "approve" | "reject") {
    setBusy(p.id);
    setError(null);
    try {
      const out = await api<Payment>(`/payments/${p.id}/${action}`, { by: name.trim(), note: notes[p.id] ?? "" });
      setDone((d) => [out, ...d]);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
    setRefresh((n) => n + 1);
  }

  const ready = name.trim().length >= 2;

  return (
    <>
      <h1>Approvals</h1>
      <p className="lede">
        Payments the rules would not let through on their own. Only a person can release them, and the desk records who did.
        The rules run again at the moment you approve, in case something changed while the payment waited.
      </p>

      <div className="card" style={{ maxWidth: 420 }}>
        <label htmlFor="approver">Your name</label>
        <input id="approver" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Recorded with every decision" />
      </div>
      <Problem error={pending.error ?? error} />

      {done.map((p) => (
        <p key={p.id} className="card" aria-live="polite">
          <Chip status={p.status} /> {money(p.amount_pence, p.currency)} to {p.payee_name} for {p.bill_id}.{" "}
          <Link href={`/payments/${p.id}`}>See the trail</Link>
        </p>
      ))}

      <h2>Waiting for you</h2>
      {pending.data?.length === 0 && <p className="muted">Nothing is waiting.</p>}
      {pending.data?.map((p) => (
        <div key={p.id} className="card">
          <div className="row spread">
            <span><b>{money(p.amount_pence, p.currency)}</b> to {p.payee_name ?? p.payee_id} for {p.bill_id}</span>
            <Link href={`/payments/${p.id}`}>See the trail</Link>
          </div>
          <p className="muted">The agent’s reason: “{p.reason}”</p>
          <Why p={p} />
          <label htmlFor={`note-${p.id}`} style={{ marginTop: 10 }}>Note (optional)</label>
          <input id={`note-${p.id}`} type="text" value={notes[p.id] ?? ""} maxLength={300}
            onChange={(e) => setNotes({ ...notes, [p.id]: e.target.value })} placeholder="What you checked" />
          <div className="row" style={{ marginTop: 10 }}>
            <button disabled={!ready || busy === p.id} onClick={() => decide(p, "approve")}>Approve and pay</button>
            <button className="quiet" disabled={!ready || busy === p.id} onClick={() => decide(p, "reject")}>Reject</button>
            {!ready && <span className="muted">Enter your name first.</span>}
          </div>
        </div>
      ))}

      <h2>Handed over by the agent</h2>
      <p className="muted">Requests the agent would not turn into a payment. Nothing here moves money.</p>
      {handed.data?.length === 0 && <p className="muted">Nothing has been handed over.</p>}
      {handed.data?.map((e) => {
        const args = (e.payload.args ?? {}) as { reason?: string; summary?: string; bill_id?: string };
        return (
          <div key={e.id} className="card">
            <div className="row spread">
              <b>{args.bill_id ?? "No bill"}: {(args.reason ?? "other").replaceAll("_", " ")}</b>
              <span className="muted">{when(e.ts)}</span>
            </div>
            <p>{args.summary}</p>
          </div>
        );
      })}
    </>
  );
}
