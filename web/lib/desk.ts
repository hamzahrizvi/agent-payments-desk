// Types and helpers shared by every page. The desk API is the Python service in the repo root.
export const API = process.env.NEXT_PUBLIC_DESK_API ?? "http://127.0.0.1:8000";

export type Reason = { rule: string; outcome: string; text: string };
export type Review = { risk: "low" | "medium" | "high"; flags: string[]; summary: string };
export type Payment = {
  id: number; bill_id: string; payee_id: string; payee_name: string | null;
  amount_pence: number; currency: string; reason: string; status: string; decision: string | null;
  reasons: Reason[]; review: Review | null; decided_by: string | null; decision_note: string | null;
  rail_ref: string | null; failure: string | null; source: string; run_id: string | null;
  created_at: string; executed_at: string | null;
};
export type DeskEvent = {
  id: number; ts: string; run_id: string | null; payment_id: number | null;
  actor: string; type: string; payload: Record<string, unknown>; hash: string;
};
export type Bill = {
  id: string; supplier_name: string; invoice_no: string; amount_pence: number; currency: string;
  due_date: string; status: string; last_payment_status: string | null;
};
export type Verify = { ok: boolean; events: number; broken_at: number | null };
export type Metrics = { balance_pence: number; payments: Record<string, number>; escalations: number; audit: Verify };
export type Policy = { limits: Record<string, number | string>; rules: { id: string; outcome: string; text: string }[]; model: string };
export type Escalation = { reason?: string; summary?: string; bill_id?: string };
export type RunResult = {
  run_id: string; model: string; outcome: string; answer: string | null;
  payments: Payment[]; escalations: Escalation[]; tokens: number;
};

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API + path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error("The desk API is not running. Start it with: uvicorn api:app --port 8000");
  }
  if (!res.ok) throw new Error(`The desk API answered ${res.status} for ${path}`);
  return res.json();
}

export function money(pence: number, currency = "GBP"): string {
  const n = (pence / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "GBP" ? `£${n}` : `${currency} ${n}`;
}

export function when(ts: string | null): string {
  return ts ? new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
}

export const STATUS: Record<string, { label: string; tone: string }> = {
  proposed: { label: "Requested", tone: "plain" },
  pending_approval: { label: "Waiting for a person", tone: "wait" },
  blocked: { label: "Stopped by the rules", tone: "stop" },
  rejected: { label: "Rejected", tone: "stop" },
  executed: { label: "Paid", tone: "ok" },
  failed: { label: "Failed", tone: "stop" },
  unpaid: { label: "Unpaid", tone: "plain" },
  paid: { label: "Paid", tone: "ok" },
};
