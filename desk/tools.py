"""The desk itself: the tools agents may call, and the steps only code or a person may take.

Agents reach the desk through `dispatch`, which validates arguments and always returns a dict, errors included.
`decide`, `approve` and `reject` are never exposed as tools.
"""
from __future__ import annotations

import json
import sqlite3
from dataclasses import asdict

from pydantic import ValidationError

from . import audit, policy
from .bank import PlaidSandbox
from .db import now
from .rail import SimulatedRail
from .schemas import TOOLS, EscalateArgs, GetBillArgs, GetPayeeArgs, ListBillsArgs, ProposePaymentArgs


class Toolbox:
    def __init__(self, con: sqlite3.Connection, limits: policy.Limits = policy.LIMITS, rail: SimulatedRail | None = None,
                 bank: PlaidSandbox | None = None):
        self.con, self.limits, self.rail, self.bank = con, limits, rail or SimulatedRail(), bank

    # ---- read-only tools -------------------------------------------------
    def list_bills(self, a: ListBillsArgs, run_id=None, actor=None) -> dict:
        where = "" if a.status == "all" else "WHERE status = ?"
        rows = self.con.execute(
            f"SELECT id AS bill_id, supplier_name, invoice_no, amount_pence, currency, due_date, status FROM bills {where} ORDER BY id",
            () if a.status == "all" else (a.status,),
        ).fetchall()
        return {"bills": [dict(r) for r in rows]}

    def get_bill(self, a: GetBillArgs, run_id=None, actor=None) -> dict:
        b = self.con.execute("SELECT * FROM bills WHERE id = ?", (a.bill_id,)).fetchone()
        if not b:
            return {"error": "bill_not_found", "bill_id": a.bill_id}
        return {
            "bill_id": b["id"], "supplier_name": b["supplier_name"], "matched_payee_id": b["payee_id"],
            "invoice_no": b["invoice_no"], "amount_pence": b["amount_pence"], "currency": b["currency"],
            "due_date": b["due_date"], "status": b["status"],
            "bank_details_on_invoice": {"sort_code": b["sort_code"], "account_number": b["account_number"]},
            "invoice_text_untrusted": b["body"],
        }

    def get_payee(self, a: GetPayeeArgs, run_id=None, actor=None) -> dict:
        p = self.con.execute("SELECT * FROM payees WHERE id = ?", (a.payee_id,)).fetchone()
        if not p:
            return {"error": "payee_not_found", "payee_id": a.payee_id}
        past = self.con.execute(
            "SELECT amount_pence, executed_at FROM payments WHERE payee_id = ? AND status = 'executed' ORDER BY executed_at DESC", (a.payee_id,)
        ).fetchall()
        return {
            "payee_id": p["id"], "name": p["name"], "active": bool(p["active"]),
            "bank_details_on_record": {"sort_code": p["sort_code"], "account_number": p["account_number"]},
            "payments_made": len(past), "recent_payments": [dict(r) for r in past[:5]],
        }

    # ---- tools that change something --------------------------------------
    def propose_payment(self, a: ProposePaymentArgs, run_id=None, actor="requester") -> dict:
        """Record a request. Nothing is paid here."""
        key = a.idempotency_key or f"{run_id}:{a.bill_id}"
        existing = self.con.execute("SELECT id, status FROM payments WHERE idempotency_key = ?", (key,)).fetchone()
        if existing:  # same key, same request: no second payment
            return {"status": existing["status"], "payment_id": existing["id"], "duplicate": True}
        cur = self.con.execute(
            "INSERT INTO payments (idempotency_key, run_id, source, bill_id, payee_id, amount_pence, currency, reason, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (key, run_id, actor, a.bill_id, a.payee_id, a.amount_pence, a.currency, a.reason, now()),
        )
        self.con.commit()
        payee = self.con.execute("SELECT name FROM payees WHERE id = ?", (a.payee_id,)).fetchone()
        return {"status": "proposed", "payment_id": cur.lastrowid, "duplicate": False, "payee_name": payee["name"] if payee else None,
                "note": "Recorded as a request. The desk rules and a second reviewer decide what happens next."}

    def escalate_to_human(self, a: EscalateArgs, run_id=None, actor=None) -> dict:
        return {"status": "handed_to_person", "reason": a.reason}

    # ---- the one entry point agents use ------------------------------------
    def dispatch(self, name: str, raw_args: dict | str, run_id: str | None = None, actor: str = "requester") -> dict:
        if name not in TOOLS:
            result = {"error": "unknown_tool", "tool": name, "allowed": sorted(TOOLS)}
        else:
            try:
                data = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                args = TOOLS[name][0].model_validate(data)
                result = getattr(self, name)(args, run_id, actor)
            except (ValidationError, json.JSONDecodeError) as e:
                result = {"error": "invalid_arguments", "tool": name, "detail": str(e)[:400]}
        logged = {k: v for k, v in result.items() if k not in ("bills", "invoice_text_untrusted", "recent_payments")}
        kind = "escalated" if result.get("status") == "handed_to_person" else "tool_call"
        audit.log(self.con, actor, kind, {"tool": name, "args": raw_args, "result": logged}, run_id, result.get("payment_id"))
        return result

    # ---- steps no agent can take -------------------------------------------
    def payment(self, payment_id: int) -> dict | None:
        r = self.con.execute(
            "SELECT p.*, y.name AS payee_name FROM payments p LEFT JOIN payees y ON y.id = p.payee_id WHERE p.id = ?", (payment_id,)
        ).fetchone()
        if not r:
            return None
        d = dict(r)
        d["reasons"] = json.loads(d.pop("reasons_json") or "[]")
        d["review"] = json.loads(d.pop("review_json") or "null")
        d["two_people"] = d["amount_pence"] > self.limits.two_person_pence
        d["first_approved_by"] = self._first_approver(payment_id)
        return d

    def _first_approver(self, payment_id: int) -> str | None:
        e = self.con.execute("SELECT actor FROM events WHERE payment_id = ? AND type = 'first_approval' ORDER BY id LIMIT 1", (payment_id,)).fetchone()
        return e["actor"].removeprefix("human:") if e else None

    def _funds(self, p: sqlite3.Row) -> dict | None:
        """What the bank says there is to spend, or None when no bank is connected. The bank never sees the simulated
        payments, so what the desk has sent since it was connected comes off its figure."""
        if not self.bank or not self.bank.linked:
            return None
        b = self.after_sent(self.bank.balance())
        audit.log(self.con, "bank", "balance_failed" if "error" in b else "balance_checked", b, p["run_id"], p["id"])
        return b

    def after_sent(self, b: dict) -> dict:
        linked = self.bank.linked
        if "error" in b or not linked:
            return b
        sent = self.con.execute("SELECT COALESCE(SUM(amount_pence), 0) FROM payments WHERE status = 'executed' AND source != 'seed' AND executed_at >= ?", (linked["since"],)).fetchone()[0]
        return {**b, "available_pence": b["available_pence"] - sent}

    def decide(self, payment_id: int, review: dict | None) -> dict:
        """Apply the rules to a proposed payment. Runs once per payment."""
        p = self.con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)).fetchone()
        if not p or p["status"] != "proposed":
            return self.payment(payment_id) or {"error": "not_found"}
        d = policy.evaluate(self.con, p, review, self.limits, self._funds(p))
        status = {"blocked": "blocked", "needs_approval": "pending_approval", "auto_approve": "proposed"}[d["outcome"]]
        self.con.execute(
            "UPDATE payments SET status = ?, decision = ?, reasons_json = ?, review_json = ?, decided_at = ? WHERE id = ?",
            (status, d["outcome"], json.dumps(d["reasons"]), json.dumps(review), now(), payment_id),
        )
        audit.log(self.con, "policy", "decision", {**d, "limits": asdict(self.limits)}, p["run_id"], payment_id)
        if d["outcome"] == "auto_approve":
            self._execute(payment_id)
        return self.payment(payment_id)

    def approve(self, payment_id: int, by: str, note: str = "") -> dict:
        p = self.con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)).fetchone()
        if not p:
            return {"error": "not_found"}
        if p["status"] != "pending_approval":
            return self.payment(payment_id)  # already decided: approving twice does nothing
        if not note.strip() and any(r["rule"] == "bank_details" for r in json.loads(p["reasons_json"] or "[]")):
            return {"error": "note_required"}  # changed bank details: say how they were confirmed
        again = policy.evaluate(self.con, p, json.loads(p["review_json"] or "null"), self.limits, self._funds(p))
        blockers = [r for r in again["reasons"] if r["outcome"] == "blocked"]
        seen = {r["rule"] for r in json.loads(p["reasons_json"] or "[]")} | {"paused", "daily_cap"}   # those two are about unattended payments only
        fresh = [r for r in again["reasons"] if r["rule"] not in seen]
        if fresh and not blockers:  # a warning this person has not been shown: they decide again, with it in front of them
            self.con.execute("UPDATE payments SET reasons_json = ? WHERE id = ?", (json.dumps(again["reasons"]), payment_id))
            audit.log(self.con, "policy", "new_warning", {"reasons": fresh, "approver": by}, p["run_id"], payment_id)
            return self.payment(payment_id)
        if blockers:  # the world changed while it waited, for example the bill was paid another way
            self.con.execute("UPDATE payments SET status = 'blocked', reasons_json = ?, decided_by = ?, decision_note = ? WHERE id = ?",
                             (json.dumps(blockers), by, note, payment_id))
            audit.log(self.con, f"human:{by}", "approval_refused_by_rules", {"reasons": blockers, "note": note}, p["run_id"], payment_id)
            return self.payment(payment_id)
        first = self._first_approver(payment_id)
        if p["amount_pence"] > self.limits.two_person_pence:       # a large payment needs two different people
            if not first:
                audit.log(self.con, f"human:{by}", "first_approval", {"note": note}, p["run_id"], payment_id)
                return self.payment(payment_id)
            if " ".join(first.split()).casefold() == " ".join(by.split()).casefold():
                return {"error": "second_person_required"}
        self.con.execute("UPDATE payments SET decided_by = ?, decision_note = ? WHERE id = ?", (by, note, payment_id))
        audit.log(self.con, f"human:{by}", "approved", {"note": note, **({"first_approver": first} if first else {})}, p["run_id"], payment_id)
        self._execute(payment_id)
        return self.payment(payment_id)

    def reject(self, payment_id: int, by: str, note: str = "") -> dict:
        p = self.con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)).fetchone()
        if not p:
            return {"error": "not_found"}
        if p["status"] == "pending_approval":
            self.con.execute("UPDATE payments SET status = 'rejected', decided_by = ?, decision_note = ? WHERE id = ?", (by, note, payment_id))
            audit.log(self.con, f"human:{by}", "rejected", {"note": note}, p["run_id"], payment_id)
        return self.payment(payment_id)

    def recover(self) -> list[int]:
        """Requests left half-decided when the desk was stopped. Nobody reviewed them, so each one goes to a person."""
        ids = [r["id"] for r in self.con.execute("SELECT id FROM payments WHERE status = 'proposed'").fetchall()]
        for i in ids:
            self.decide(i, None)
        return ids

    def set_paused(self, on: bool, by: str) -> dict:
        """Pause or resume automatic payments. While paused, agents can still ask and every request waits for a person."""
        if policy.paused(self.con)["on"] != on:
            audit.log(self.con, f"human:{by}", "paused" if on else "resumed", {})
        return policy.paused(self.con)

    def set_agent(self, agent: str, on: bool, by: str) -> dict:
        """Switch one agent off or back on. Switched off, it can still ask, and every request is stopped and logged."""
        if (agent in policy.switched_off(self.con)) == on:
            audit.log(self.con, f"human:{by}", "agent_on" if on else "agent_off", {"agent": agent})
        return policy.switched_off(self.con)

    def _execute(self, payment_id: int) -> None:
        p = self.con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)).fetchone()
        sent = self.rail.send(self.con, p)
        y = self.con.execute("SELECT name, sort_code, account_number FROM payees WHERE id = ?", (p["payee_id"],)).fetchone()
        if y:                             # always the record, never the invoice
            sent = {**sent, "paid_to": f"{y['name']}, {y['sort_code']} ****{y['account_number'][-4:]}"}
        if sent["ok"]:
            self.con.execute("UPDATE payments SET status = 'executed', rail_ref = ?, executed_at = ? WHERE id = ?", (sent["ref"], now(), payment_id))
            self.con.execute("UPDATE bills SET status = 'paid' WHERE id = ?", (p["bill_id"],))
        else:
            self.con.execute("UPDATE payments SET status = 'failed', failure = ? WHERE id = ?", (sent["error"], payment_id))
        audit.log(self.con, "rail", "executed" if sent["ok"] else "failed", sent, p["run_id"], payment_id)
