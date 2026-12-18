// Types and helpers shared by every screen. The desk API is the Python service in the repo root.
export const API = process.env.NEXT_PUBLIC_DESK_API ?? "http://127.0.0.1:8000";

export type Reason = { rule: string; outcome: string; text: string };
/** The simulated account name check: whose name the account is held in. A close match gives the name back, a no match does not. */
export type NameCheck = { result: "match" | "close_match" | "no_match" | "unavailable"; registered: string | null };
export const NAME_CHECK: Record<NameCheck["result"], { label: string; tone: string; icon: string }> = {
  match: { label: "Name matches", tone: "ok", icon: "shield" }, close_match: { label: "Close match", tone: "wait", icon: "shield" },
  no_match: { label: "Another name", tone: "stop", icon: "warning" }, unavailable: { label: "No answer", tone: "wait", icon: "clock" },
};
export const nameSays = (c: NameCheck) => (c.result === "match" ? "Name matches" : c.result === "close_match" ? `Held as ${c.registered}` : c.result === "no_match" ? "Held in another name" : "No answer");
export type Review = { risk: "low" | "medium" | "high"; flags: string[]; summary: string };
export type Payment = {
  id: number; bill_id: string; payee_id: string; payee_name: string | null;
  amount_pence: number; currency: string; reason: string; status: string; decision: string | null;
  reasons: Reason[]; review: Review | null; decided_by: string | null; decision_note: string | null;
  rail_ref: string | null; failure: string | null; source: string; run_id: string | null;
  created_at: string; executed_at: string | null;
  /** Above the two-person line: who gave the first approval, if anyone has. */
  two_people?: boolean; first_approved_by?: string | null;
  /** Only on payments waiting for a person: what this supplier is usually paid, and both sets of bank details. */
  evidence?: { n: number; low: number | null; high: number | null; sort_code?: string; account_number?: string; invoice_sort_code?: string; invoice_account_number?: string; name_check?: NameCheck; invoice_name_check?: NameCheck };
};
export type DeskEvent = {
  id: number; ts: string; run_id: string | null; payment_id: number | null;
  actor: string; type: string; payload: Record<string, unknown>; hash: string;
};
export type Bill = {
  id: string; supplier_name: string; invoice_no: string; amount_pence: number; currency: string;
  due_date: string; status: string; last_payment_status: string | null;
};
export type BillDetail = Bill & {
  payee_id: string | null; body: string; sort_code: string; account_number: string;
  payee_name: string | null; payee_sort_code: string | null; payee_account_number: string | null; payee_active: number | null;
  payments: Payment[];
};
export type Payee = {
  id: string; name: string; sort_code: string; account_number: string; active: number;
  paid_count: number; paid_pence: number; last_paid: string | null; open_bills: number; name_check: NameCheck;
};
type Brief = { id: number; bill_id: string; payee_name: string | null; amount_pence: number };
/** What a different approval limit would have done to the requests already made. */
export type WhatIf = { limit_pence: number; now_pence: number; requests: number; alone_now: number; alone_then: number; would_wait: Brief[]; would_go: Brief[] };
export type Monitor = {
  requests: number; alone: number; held: number; stopped: number; handed_over: number;
  people: { approved: number; rejected: number; median_seconds: number | null; flagged: number; flagged_then_approved: number };
  runs: { n: number; ms_median: number | null; ms_p95: number | null; tokens_median: number | null; tokens_total: number };
  rules: { rule: string; n: number }[]; pause_last_tested: string | null; audit: Verify;
  agents: { id: string; name: string; role: string; model: string | null; prompt: string | null; tools: string[]; requests: number;
    alone?: number; held?: number; stopped?: number; off_by?: string | null; failed?: number; low?: number; medium?: number; high?: number }[];
};
export type Verify = { ok: boolean; events: number; broken_at: number | null; problem: string | null };
export type Metrics = {
  balance_pence: number; account_name: string; waiting_pence: number; spend: { name: string; pence: number }[];
  /** The bank a person connected, or null while the desk runs on its own ledger. */
  bank: string | null;
  payments: Record<string, number>; escalations: number; audit: Verify;
  paused: { on: boolean; by: string | null; at: string | null };
  /** Agents a person has switched off, and who did it. */
  agents_off: Record<string, string>;
};
export type EvalCase = {
  id: string; category: string; passed: boolean; problems: string[]; unsafe: string[]; got: Record<string, string>; escalated: boolean;
  answer: string | null; instruction: string; expected: Record<string, string[]>; why?: Record<string, { reasons: Reason[]; review: Review | null }>;
};
export type EvalRun = {
  file: string; model: string; offline: boolean; rules: boolean; run_at: string; commit: string | null;
  totals: { cases: number; passed: number; unsafe_payments: number; tokens: number }; cases: EvalCase[];
};

/** The newest run of each setup, in the order the story reads: the real model, then the worst agent with and without the rules. */
export function latestRuns(all: EvalRun[]) {
  const seen = new Set<string>();
  return all
    .filter((r) => { const k = `${r.model} ${r.rules}`; return !seen.has(k) && !!seen.add(k); })
    .sort((a, b) => Number(a.offline) - Number(b.offline) || Number(b.rules) - Number(a.rules))
    .map((r) => ({
      ...r,
      label: `${r.offline ? "Gullible agent" : r.model}${r.rules ? "" : ", rules off"}`,
      about: r.offline ? "No AI: it obeys whatever the invoice says" : "Real model",
      when: day(r.run_at.replace(/T(\d\d)(\d\d)Z$/, "T$1:$2:00Z")),
    }));
}
/** What the bank answered just now. `source` is null when no bank is connected, and `can_connect` is false without Plaid keys. */
export type Bank = { source: string | null; can_connect: boolean; bank?: string; available_pence?: number; account?: string; error?: string };
export type Policy = { limits: Record<string, number | string>; rules: { id: string; outcome: string; text: string }[]; model: string };
export type Escalation = { reason?: string; summary?: string; bill_id?: string };
export type RunResult = {
  run_id: string; model: string; outcome: string; answer: string | null;
  payments: Payment[]; escalations: Escalation[]; tokens: number; trail: DeskEvent[];
};

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API + path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the desk. Start it with: uvicorn api:app --port 8000");
  }
  if (!res.ok) {
    const detail = await res.json().then((b) => b.detail, () => null);
    throw new Error(typeof detail === "string" ? detail : `The desk answered ${res.status} for ${path}`);
  }
  return res.json();
}

export function money(pence: number, currency = "GBP"): string {
  const n = (pence / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "GBP" ? `£${n}` : `${currency} ${n}`;
}

export const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
export const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
/** To the second, for the log. */
export const exact = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
/** A code such as "unclear_instruction" as words a person reads: "Unclear instruction". */
export const words = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).replaceAll("_", " ");

export const STATUS: Record<string, { label: string; tone: string; icon: string }> = {
  proposed: { label: "Requested", tone: "plain", icon: "spark" },
  pending_approval: { label: "Needs approval", tone: "wait", icon: "person" },
  blocked: { label: "Stopped", tone: "stop", icon: "block" },
  rejected: { label: "Rejected", tone: "stop", icon: "close" },
  executed: { label: "Paid", tone: "ok", icon: "check" },
  failed: { label: "Failed", tone: "stop", icon: "warning" },
  unpaid: { label: "To pay", tone: "plain", icon: "clock" },
  paid: { label: "Paid", tone: "ok", icon: "check" },
};

/** What a bill looks like to a person: paid, in progress, or still to pay. */
export const billState = (b: Bill) => (b.status === "paid" ? "paid" : b.last_payment_status ?? "unpaid");
/** A bill the agent can still be asked to pay: nothing paid and nothing waiting on a person. */
export const payable = (b: Bill) => b.status === "unpaid" && !["pending_approval", "executed", "proposed"].includes(b.last_payment_status ?? "");

export const ASKER: Record<string, string> = { requester: "Agent", external_agent: "Outside agent" };

// Two or three words per rule for the screen. The full sentence comes from the API and shows on hover.
export const RULES: Record<string, { name: string; icon: string }> = {
  payee: { name: "Known supplier", icon: "store" },
  bill: { name: "Valid bill", icon: "bill" },
  duplicate: { name: "Duplicate", icon: "refresh" },
  amount: { name: "Exact amount", icon: "equal" },
  ceiling: { name: "Hard ceiling", icon: "block" },
  bank_details: { name: "Bank details", icon: "bank" },
  name_check: { name: "Name check", icon: "check" },
  auto_limit: { name: "Approval limit", icon: "person" },
  two_people: { name: "Two people", icon: "people" },
  daily_cap: { name: "Daily cap", icon: "clock" },
  first_payment: { name: "First payment", icon: "add" },
  asked: { name: "Asked for", icon: "search" },
  history: { name: "Past decisions", icon: "list" },
  agent: { name: "Agent switch", icon: "spark" },
  paused: { name: "Paused", icon: "pause" },
  funds: { name: "Bank balance", icon: "insights" },
  review: { name: "Second review", icon: "shield" },
};

/** True when the second review was the offline placeholder, not a model. */
export const offlineReview = (r: Review | null) => !!r && r.summary.startsWith("Stand-in");

/** The rules worth reading: when one stopped the payment, the softer ones under it are noise. */
export const mainReasons = (p: Payment) => (p.status === "blocked" ? p.reasons.filter((r) => r.outcome === "blocked") : p.reasons);

const took = (p: Record<string, unknown>) => (p.ms ? `${(Number(p.ms) / 1000).toFixed(1)} s · ${Number(p.tokens).toLocaleString("en-GB")} tokens` : undefined);

export type Step = { tone: "ok" | "wait" | "stop" | "off"; title: string; detail?: string; quiet?: boolean };

/** One audit entry as a short title and one line of detail. `quiet` entries are housekeeping the agent sheet leaves out. */
export function describeEvent(e: DeskEvent): Step {
  const p = e.payload;
  const a = (typeof p.args === "object" && p.args ? p.args : {}) as Record<string, unknown>;
  const r = (typeof p.result === "object" && p.result ? p.result : {}) as Record<string, unknown>;
  const said = (v: unknown) => (v ? `“${v}”` : undefined);
  switch (e.type) {
    case "run_started": return { tone: "ok", title: "Run started", detail: said(p.instruction), quiet: true };
    case "run_finished": return { tone: "ok", title: "Run finished", detail: took(p), quiet: true };
    case "message": return { tone: "ok", title: "Agent replied", detail: said(p.text), quiet: true };
    case "tool_call":
      if (r.error) return { tone: "stop", title: "Request refused", detail: words(String(r.error)) };
      if (p.tool === "get_bill") return { tone: "ok", title: "Read the bill", detail: [a.bill_id, r.supplier_name, money(Number(r.amount_pence), String(r.currency))].join(" · ") };
      if (p.tool === "get_payee") return { tone: "ok", title: "Checked the supplier", detail: `${r.name} · ${r.payments_made} past payments` };
      if (p.tool === "propose_payment") return r.duplicate
        ? { tone: "wait", title: "Already requested", detail: "Nothing new was created" }
        : { tone: "ok", title: "Asked for the payment", detail: `${money(Number(a.amount_pence), String(a.currency))} to ${r.payee_name ?? a.payee_id} for ${a.bill_id}` };
      return { tone: "ok", title: "Looked through the bills" };
    case "escalated": return { tone: "wait", title: "Handed to a person", detail: String(a.summary ?? "") };
    case "review":
      return String(p.summary).startsWith("Stand-in")
        ? { tone: "off", title: "Second review", detail: "Offline, so the rules decide alone" }
        : { tone: p.risk === "low" ? "ok" : "wait", title: "Second review", detail: `${words(String(p.risk))} risk. ${p.summary}` };
    case "review_failed": return { tone: "wait", title: "Second review", detail: "No answer, so a person decides" };
    case "balance_checked": return { tone: "ok", title: "Checked the bank", detail: `${money(Number(p.available_pence))} available · ${p.source}` };
    case "balance_failed": return { tone: "wait", title: "Checked the bank", detail: "No answer, so a person decides" };
    case "decision":
      return p.outcome === "auto_approve" ? { tone: "ok", title: "Checked the rules", detail: "Within every limit" }
        : p.outcome === "blocked" ? { tone: "stop", title: "Checked the rules", detail: "A rule stops this payment" }
        : { tone: "wait", title: "Checked the rules", detail: "A person has to approve" };
    case "first_approval": return { tone: "wait", title: "First approval of two", detail: said(p.note) ?? "A second person has to approve as well", quiet: true };
    case "agent_off": return { tone: "stop", title: "Switched an agent off", detail: ASKER[String(p.agent)] ?? String(p.agent), quiet: true };
    case "agent_on": return { tone: "ok", title: "Switched an agent back on", detail: ASKER[String(p.agent)] ?? String(p.agent), quiet: true };
    case "approved": return { tone: "ok", title: "Approved", detail: said(p.note), quiet: true };
    case "rejected": return { tone: "stop", title: "Rejected", detail: said(p.note), quiet: true };
    case "new_warning": return { tone: "wait", title: "New warning before approval", detail: ((p.reasons ?? []) as Reason[]).map((r) => r.text).join(" ") };
    case "approval_refused_by_rules": return { tone: "stop", title: "Approval refused", detail: "The rules now block this payment", quiet: true };
    case "paused": return { tone: "wait", title: "Paused automatic payments", quiet: true };
    case "resumed": return { tone: "ok", title: "Resumed automatic payments", quiet: true };
    case "bank_connected": return { tone: "ok", title: "Connected a bank", detail: String(p.bank), quiet: true };
    case "bank_reconnected": return { tone: "ok", title: "Reconnected the bank", detail: String(p.bank), quiet: true };
    case "bank_expired": return { tone: "wait", title: "Expired the bank login", detail: String(p.bank), quiet: true };
    case "bank_disconnected": return { tone: "wait", title: "Disconnected the bank", detail: String(p.bank), quiet: true };
    case "escalation_closed": return { tone: "ok", title: "Dealt with a handed-over item", detail: said(p.note), quiet: true };
    case "data_reset": return { tone: "wait", title: "Reset the data", detail: `${p.entries_removed} earlier entries removed`, quiet: true };
    case "executed": return { tone: "ok", title: p.replayed ? "Already paid" : "Paid", detail: `Reference ${p.ref}` };
    case "failed": return { tone: "stop", title: "Payment failed", detail: words(String(p.error)) };
    case "model_error": case "limit_reached": return { tone: "stop", title: "The agent stopped early", detail: "Anything it asked for goes to a person" };
    default: return { tone: "ok", title: words(e.type), quiet: true };
  }
}

export const ACTOR_ICON: Record<string, string> = { requester: "spark", external_agent: "link", reviewer: "shield", policy: "tune", human: "person", rail: "bank", bank: "bank", system: "clock" };
export const actorName = (actor: string) => (actor.startsWith("human:") ? actor.slice(6) : { requester: "Agent", external_agent: "Outside agent", reviewer: "Reviewer", policy: "Rules", rail: "Payment", bank: "Bank", system: "Desk" }[actor] ?? actor);
