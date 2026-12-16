"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { DeskEvent, money, Payment, Reason, when } from "@/lib/desk";
import { Chip, Problem, useApi, Why } from "../../ui";

type P = Record<string, unknown>;

/** One plain sentence per event, so the trail reads like a story and the raw record stays one click away. */
function describe(e: DeskEvent): string {
  const p = e.payload as P;
  const args = (typeof p.args === "object" && p.args ? p.args : {}) as P;
  const result = (p.result ?? {}) as P;
  switch (e.type) {
    case "run_started": return `Run started with the instruction “${p.instruction}”. Model: ${p.model}.`;
    case "tool_call":
      if (result.error) return `Tried ${p.tool} and got an error back: ${String(result.error).replaceAll("_", " ")}.`;
      if (p.tool === "propose_payment") return result.duplicate
        ? "Requested the same payment again. The desk recognised it and created nothing new."
        : `Requested ${money(Number(args.amount_pence), String(args.currency))} to ${args.payee_id} for ${args.bill_id}: “${args.reason}”`;
      return `Read ${p.tool === "get_bill" ? `bill ${args.bill_id}` : p.tool === "get_payee" ? `payee ${args.payee_id}` : "the list of bills"}.`;
    case "escalated": return `Handed to a person (${String(args.reason).replaceAll("_", " ")}): ${args.summary}`;
    case "message": return `Said: “${p.text}”`;
    case "review": return `Rated the payment ${p.risk} risk. ${p.summary}`;
    case "review_failed": return "Did not return a usable review, so the rules send the payment to a person.";
    case "model_error": return `The model call failed: ${p.error}`;
    case "limit_reached": return "Hit the step or token limit and was stopped.";
    case "decision": return `Decided: ${String(p.outcome).replaceAll("_", " ")}.`;
    case "approved": return `Approved${p.note ? `: “${p.note}”` : "."}`;
    case "rejected": return `Rejected${p.note ? `: “${p.note}”` : "."}`;
    case "approval_refused_by_rules": return "Tried to approve, but the rules now block this payment.";
    case "executed": return p.replayed ? `Already sent as ${p.ref}. Nothing moved a second time.` : `Paid. Reference ${p.ref}.`;
    case "failed": return `Payment failed: ${String(p.error).replaceAll("_", " ")}.`;
    case "run_finished": return "Run finished.";
    default: return e.type;
  }
}

export default function Trail() {
  const { id } = useParams<{ id: string }>();
  const { data: p, error } = useApi<Payment & { trail: DeskEvent[] }>(`/payments/${id}`);

  if (error) return <Problem error={error} />;
  if (!p) return <p className="muted">Loading the trail…</p>;
  return (
    <>
      <p><Link href="/">← Back to the desk</Link></p>
      <h1>Payment #{p.id}</h1>
      <div className="card">
        <div className="row spread">
          <span><b>{money(p.amount_pence, p.currency)}</b> to {p.payee_name ?? p.payee_id} for {p.bill_id}</span>
          <Chip status={p.status} />
        </div>
        <p className="muted">Reason given: “{p.reason}”</p>
        <Why p={p} />
        {p.rail_ref && <p className="muted">Payment reference {p.rail_ref}</p>}
        {p.status === "pending_approval" && <p><Link href="/approvals">Go to approvals</Link></p>}
      </div>

      <h2>What happened, in order</h2>
      <p className="muted">Everything from the run that produced this payment. Each line is one entry in the audit log.</p>
      <ol className="trail">
        {p.trail.map((e) => (
          <li key={e.id} className={e.actor.split(":")[0]}>
            <div className="who">{e.actor.replace("human:", "person: ")} · {when(e.ts)} · event {e.id}</div>
            <div>{describe(e)}</div>
            {e.type === "decision" && (
              <ul>{((e.payload.reasons ?? []) as Reason[]).map((r, i) => <li key={i} style={{ padding: 0 }}>{r.text}</li>)}</ul>
            )}
            <details>
              <summary>Raw record</summary>
              <pre>{JSON.stringify(e.payload, null, 1)}{"\n"}hash {e.hash}</pre>
            </details>
          </li>
        ))}
      </ol>
    </>
  );
}
