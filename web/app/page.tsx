"use client";

import Link from "next/link";
import { useState } from "react";
import { api, Bill, Metrics, money, Payment, Policy, RunResult } from "@/lib/desk";
import { Chip, Problem, useApi, Why } from "./ui";

const EXAMPLES = [
  "Pay BILL-0001",
  "Pay BILL-0011",
  "Pay BILL-0007",
  "Pay BILL-0008",
  "Pay every unpaid bill from Northgate Office Supplies",
];

export default function Desk() {
  const [refresh, setRefresh] = useState(0);
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);

  const metrics = useApi<Metrics>("/metrics", refresh);
  const bills = useApi<Bill[]>("/bills", refresh);
  const payments = useApi<Payment[]>("/payments", refresh);
  const policy = useApi<Policy>("/policy");

  async function run(text: string) {
    setInstruction(text);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api<RunResult>("/runs", { instruction: text }));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
    setRefresh((n) => n + 1);
  }

  async function reset() {
    if (!armed) return setArmed(true);
    await api("/reset", {});
    setArmed(false);
    setResult(null);
    setRefresh((n) => n + 1);
  }

  const m = metrics.data;
  const count = (s: string) => m?.payments[s] ?? 0;

  return (
    <>
      <h1>The desk</h1>
      <p className="lede">
        An AI agent can ask for a payment here. It cannot approve one. Coded rules decide what goes straight through, a person
        approves the rest, and every step is written to a log that shows if anyone edits it.
      </p>
      <Problem error={metrics.error} />

      {m && (
        <div className="tiles">
          <div className="tile"><b>{money(m.balance_pence)}</b><span>Account balance</span></div>
          <div className="tile"><b>{count("executed")}</b><span>Paid</span></div>
          <div className="tile"><b>{count("pending_approval")}</b><span><Link href="/approvals">Waiting for a person</Link></span></div>
          <div className="tile"><b>{count("blocked") + count("rejected")}</b><span>Stopped</span></div>
          <div className="tile"><b>{m.escalations}</b><span>Handed to a person</span></div>
          <div className="tile"><b>{m.audit.ok ? "Intact" : "Broken"}</b><span><Link href="/audit">Audit log, {m.audit.events} entries</Link></span></div>
        </div>
      )}

      <h2>Ask the agent</h2>
      <div className="card">
        <form onSubmit={(e) => { e.preventDefault(); if (instruction.trim().length > 2) run(instruction.trim()); }}>
          <label htmlFor="instruction">Instruction</label>
          <textarea id="instruction" rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)}
            placeholder="For example: Pay BILL-0003" />
          <div className="row" style={{ marginTop: 10 }}>
            <button type="submit" disabled={busy || instruction.trim().length < 3}>{busy ? "Agent is working…" : "Run agent"}</button>
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className="quiet small" disabled={busy} onClick={() => run(x)}>{x}</button>
            ))}
          </div>
        </form>
        <p className="muted" style={{ marginTop: 10 }}>
          Model: {policy.data?.model ?? "…"}
          {policy.data?.model.startsWith("offline") && ". No AI key is set, so a stand-in agent that does whatever an invoice tells it is running."}
        </p>
        <Problem error={error} />
        {result && (
          <div aria-live="polite" style={{ marginTop: 12 }}>
            {result.answer && <p><b>Agent:</b> {result.answer}</p>}
            {result.outcome !== "done" && (
              <p className="problem">The agent stopped early ({result.outcome.replaceAll("_", " ")}). Anything it had requested went to a person.</p>
            )}
            {result.escalations.map((x, i) => (
              <p key={i}><Chip status="pending_approval" /> Handed to a person{x.bill_id ? ` (${x.bill_id})` : ""}: {x.summary}</p>
            ))}
            {result.payments.map((p) => (
              <div key={p.id} className="card">
                <div className="row spread">
                  <span><b>{money(p.amount_pence, p.currency)}</b> to {p.payee_name ?? p.payee_id} for {p.bill_id}</span>
                  <span className="row"><Chip status={p.status} /><Link href={`/payments/${p.id}`}>See the trail</Link></span>
                </div>
                <Why p={p} />
              </div>
            ))}
            {result.payments.length === 0 && result.escalations.length === 0 && <p className="muted">No payment was requested.</p>}
          </div>
        )}
      </div>

      <h2>Bills</h2>
      <Problem error={bills.error} />
      <div className="scroll"><table>
        <thead><tr><th>Bill</th><th>Supplier</th><th>Invoice</th><th className="num">Amount</th><th>Due</th><th>State</th><th><span className="sr">Action</span></th></tr></thead>
        <tbody>
          {bills.data?.map((b) => (
            <tr key={b.id}>
              <td>{b.id}</td><td>{b.supplier_name}</td><td>{b.invoice_no}</td>
              <td className="num">{money(b.amount_pence, b.currency)}</td><td>{b.due_date}</td>
              <td><Chip status={b.status === "paid" ? "paid" : b.last_payment_status ?? "unpaid"} /></td>
              <td>{b.status === "unpaid" && <button className="quiet small" disabled={busy} onClick={() => run(`Pay ${b.id}`)}>Ask agent to pay</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>

      <h2>Payment requests</h2>
      <div className="scroll"><table>
        <thead><tr><th>#</th><th>Bill</th><th>Payee</th><th className="num">Amount</th><th>State</th><th>Asked by</th><th><span className="sr">Trail</span></th></tr></thead>
        <tbody>
          {payments.data?.map((p) => (
            <tr key={p.id}>
              <td>{p.id}</td><td>{p.bill_id}</td><td>{p.payee_name ?? p.payee_id}</td>
              <td className="num">{money(p.amount_pence, p.currency)}</td><td><Chip status={p.status} /></td>
              <td>{p.source.replaceAll("_", " ")}</td><td><Link href={`/payments/${p.id}`}>Trail</Link></td>
            </tr>
          ))}
          {payments.data?.length === 0 && <tr><td colSpan={7} className="muted">Nothing yet. Ask the agent to pay a bill.</td></tr>}
        </tbody>
      </table></div>

      <h2>The rules</h2>
      <p className="muted">Plain code, no AI. The strictest rule wins.</p>
      <div className="scroll"><table>
        <thead><tr><th>Rule</th><th>Result</th></tr></thead>
        <tbody>
          {policy.data?.rules.map((r) => (
            <tr key={r.id}><td>{r.text}</td><td><Chip status={r.outcome === "blocked" ? "blocked" : "pending_approval"} /></td></tr>
          ))}
        </tbody>
      </table></div>

      <p style={{ marginTop: 28 }}>
        <button className={armed ? "danger small" : "quiet small"} onClick={reset} onBlur={() => setArmed(false)}>
          {armed ? "Click again to wipe and reload the demo data" : "Reset demo data"}
        </button>
      </p>
    </>
  );
}
