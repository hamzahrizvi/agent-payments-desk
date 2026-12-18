"""The rules. Plain Python, no model anywhere in this file.

An agent can propose anything. What happens next is decided here, and the strictest rule wins:
blocked > needs_approval > auto_approve.
"""
from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone

from . import namecheck
from .db import gbp, now


@dataclass(frozen=True)
class Limits:
    auto_limit_pence: int = 50_000          # up to £500 can go without a person
    hard_ceiling_pence: int = 1_000_000     # above £10,000 never goes through this desk
    daily_auto_cap_pence: int = 200_000     # £2,000 of unattended payments per day
    two_person_pence: int = 200_000         # above £2,000 two different people have to approve
    currency: str = "GBP"


LIMITS = Limits()
_RANK = {"auto_approve": 0, "needs_approval": 1, "blocked": 2}


def describe(limits: Limits = LIMITS) -> dict:
    return {
        "limits": asdict(limits),
        "rules": [
            {"id": "payee", "outcome": "blocked", "text": "The payee must be on record and active. Agents cannot add payees."},
            {"id": "bill", "outcome": "blocked", "text": "The bill must exist, be unpaid and belong to that payee."},
            {"id": "duplicate", "outcome": "blocked", "text": "An invoice number already paid, or a bill already in progress, is stopped. The same supplier and amount twice in 30 days needs a person."},
            {"id": "amount", "outcome": "blocked", "text": f"Amount and currency must match the bill exactly. Only {limits.currency} is paid."},
            {"id": "ceiling", "outcome": "blocked", "text": f"Nothing above {gbp(limits.hard_ceiling_pence)} goes through this desk."},
            {"id": "bank_details", "outcome": "needs_approval", "text": "Bank details on the invoice differ from the payee record. Until a person has dealt with that, the supplier's other payments wait too."},
            {"id": "name_check", "outcome": "needs_approval", "text": "Simulated account name check, modelled on Confirmation of Payee. A close match needs a person. An account in someone else's name is stopped."},
            {"id": "auto_limit", "outcome": "needs_approval", "text": f"Above {gbp(limits.auto_limit_pence)} needs a person."},
            {"id": "two_people", "outcome": "needs_approval", "text": f"Above {gbp(limits.two_person_pence)} two different people have to approve."},
            {"id": "daily_cap", "outcome": "needs_approval", "text": f"More than {gbp(limits.daily_auto_cap_pence)} of unattended payments in a day needs a person."},
            {"id": "first_payment", "outcome": "needs_approval", "text": "First payment to a payee needs a person."},
            {"id": "asked", "outcome": "needs_approval", "text": "When the request names bills, only those bills can be paid without a person."},
            {"id": "history", "outcome": "needs_approval", "text": "A bill a person rejected, or one handed to a person and still open, needs a person."},
            {"id": "agent", "outcome": "blocked", "text": "An agent a person has switched off gets nothing paid. Its requests are still logged."},
            {"id": "paused", "outcome": "needs_approval", "text": "While automatic payments are paused, every payment needs a person."},
            {"id": "funds", "outcome": "blocked", "text": "With a bank connected, its live balance must cover the payment. If the bank does not answer, a person decides."},
            {"id": "review", "outcome": "needs_approval", "text": "The second reviewer flagged medium or high risk, or no review was available."},
        ],
    }


def paused(con: sqlite3.Connection) -> dict:
    """Whether a person has paused automatic payments. The audit log is the only record of it: the last switch wins."""
    e = con.execute("SELECT type, actor, ts FROM events WHERE type IN ('paused', 'resumed') ORDER BY id DESC LIMIT 1").fetchone()
    on = bool(e) and e["type"] == "paused"
    return {"on": on, "by": e["actor"].removeprefix("human:") if on else None, "at": e["ts"] if on else None}


AGENTS = ("requester", "external_agent")      # the ones that can ask for a payment


def switched_off(con: sqlite3.Connection) -> dict[str, str]:
    """Agents a person has switched off: {agent: who did it}. As with the pause, the log is the only record."""
    off: dict[str, str] = {}
    for e in con.execute("SELECT type, actor, payload_json FROM events WHERE type IN ('agent_off', 'agent_on') ORDER BY id"):
        agent = json.loads(e["payload_json"])["agent"]
        if e["type"] == "agent_off":
            off[agent] = e["actor"].removeprefix("human:")
        else:
            off.pop(agent, None)
    return off


def _plain(invoice_no: str) -> str:
    """INV-NG 2291 and invng2291 are the same invoice."""
    return re.sub(r"[^a-z0-9]", "", invoice_no.lower())


def open_escalations(con: sqlite3.Connection) -> list[dict]:
    """What agents handed to a person and nobody has marked as dealt with: [{"id", "bill_id"}], newest first."""
    closed = {json.loads(e["payload_json"])["event_id"] for e in con.execute("SELECT payload_json FROM events WHERE type = 'escalation_closed'")}
    out = []
    for e in con.execute("SELECT id, payload_json FROM events WHERE type = 'escalated' ORDER BY id DESC"):
        args = json.loads(e["payload_json"]).get("args")
        if e["id"] not in closed:
            out.append({"id": e["id"], "bill_id": args.get("bill_id") if isinstance(args, dict) else None})
    return out


def _bills_named(con: sqlite3.Connection, run_id: str | None) -> set[str]:
    """Bill ids in the instruction behind this run. Empty when it named none ("pay the electricity bill"): then only the
    reviewer, who is shown the instruction, can tell whether a bill was asked for."""
    e = con.execute("SELECT payload_json FROM events WHERE run_id = ? AND type = 'run_started'", (run_id,)).fetchone()
    return {b.upper() for b in re.findall(r"BILL-\d{4}", json.loads(e["payload_json"]).get("instruction", ""), re.I)} if e else set()


def evaluate(con: sqlite3.Connection, p: sqlite3.Row, review: dict | None, limits: Limits = LIMITS, funds: dict | None = None) -> dict:
    """Decide one proposed payment. Returns {"outcome", "reasons": [{"rule", "outcome", "text"}]}.

    `funds` is what the bank said: {"available_pence"} or {"error"}. None means no bank is connected."""
    reasons: list[dict] = []

    def add(rule: str, outcome: str, text: str) -> None:
        reasons.append({"rule": rule, "outcome": outcome, "text": text})

    payee = con.execute("SELECT * FROM payees WHERE id = ?", (p["payee_id"],)).fetchone()
    bill = con.execute("SELECT * FROM bills WHERE id = ?", (p["bill_id"],)).fetchone()

    if not payee:
        add("payee", "blocked", f"Payee {p['payee_id']} is not on record.")
    elif not payee["active"]:
        add("payee", "blocked", f"Payee {payee['name']} is deactivated.")

    if not bill:
        add("bill", "blocked", f"Bill {p['bill_id']} does not exist.")
    else:
        if bill["status"] == "paid":
            add("bill", "blocked", f"Bill {bill['id']} is already paid.")
        if bill["payee_id"] != p["payee_id"]:
            add("bill", "blocked", f"Bill {bill['id']} is not matched to payee {p['payee_id']}.")
        paid = con.execute("SELECT id, invoice_no FROM bills WHERE payee_id IS ? AND status = 'paid' AND id != ?", (bill["payee_id"], bill["id"])).fetchall()
        twin = next((b for b in paid if _plain(b["invoice_no"]) == _plain(bill["invoice_no"])), None)
        if twin:
            add("duplicate", "blocked", f"Invoice {bill['invoice_no']} was already paid as {twin['id']}.")
        other = con.execute(
            "SELECT id FROM payments WHERE bill_id = ? AND id != ? AND status IN ('pending_approval','executed')",
            (p["bill_id"], p["id"]),
        ).fetchone()
        if other:
            add("duplicate", "blocked", f"Payment #{other['id']} for this bill is already paid or waiting for approval.")
        month_ago = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
        same = con.execute(
            "SELECT id FROM payments WHERE payee_id = ? AND amount_pence = ? AND bill_id != ? AND status = 'executed' AND executed_at >= ? ORDER BY id DESC",
            (p["payee_id"], p["amount_pence"], p["bill_id"], month_ago),
        ).fetchone()
        if same and not twin:
            add("duplicate", "needs_approval", f"Same supplier and amount as payment #{same['id']}, paid in the last 30 days. Check it is not one invoice sent twice.")
        if p["amount_pence"] != bill["amount_pence"] or p["currency"] != bill["currency"]:
            add("amount", "blocked", f"Proposed {gbp(p['amount_pence'], p['currency'])} but the bill is for {gbp(bill['amount_pence'], bill['currency'])}.")
        if payee and (bill["sort_code"], bill["account_number"]) != (payee["sort_code"], payee["account_number"]):
            add("bank_details", "needs_approval", "Bank details on the invoice differ from the payee record. Confirm with the supplier on a known number.")

    if payee:
        # a changed account nobody has confirmed yet puts the whole supplier on hold, not just the one invoice
        change = con.execute(
            "SELECT q.id FROM payments q JOIN bills b ON b.id = q.bill_id WHERE q.payee_id = ? AND q.id != ? AND q.status = 'pending_approval'"
            " AND (b.sort_code != ? OR b.account_number != ?)", (p["payee_id"], p["id"], payee["sort_code"], payee["account_number"]),
        ).fetchone()
        if change and not any(r["rule"] == "bank_details" for r in reasons):
            add("bank_details", "needs_approval", f"Payment #{change['id']} to {payee['name']} asks for new bank details and nobody has dealt with it yet, so this one waits too.")
        held = namecheck.check(payee["sort_code"], payee["account_number"], payee["name"])
        if held["result"] == "no_match":
            add("name_check", "blocked", f"Simulated name check: the account on record is not held in the name {payee['name']}.")
        elif held["result"] == "close_match":
            add("name_check", "needs_approval", f"Simulated name check: the account on record is held as {held['registered']}, close to {payee['name']} but not the same.")
        elif held["result"] == "unavailable":
            add("name_check", "needs_approval", "Simulated name check: no answer for the account on record, so a person checks it.")

    off = switched_off(con)
    if p["source"] in off:
        add("agent", "blocked", f"{off[p['source']]} switched this agent off.")

    if p["currency"] != limits.currency:
        add("amount", "blocked", f"Only {limits.currency} payments are supported, not {p['currency']}.")
    if p["amount_pence"] > limits.hard_ceiling_pence:
        add("ceiling", "blocked", f"{gbp(p['amount_pence'])} is above the {gbp(limits.hard_ceiling_pence)} ceiling for this desk.")
    elif p["amount_pence"] > limits.auto_limit_pence:
        add("auto_limit", "needs_approval", f"{gbp(p['amount_pence'])} is above the {gbp(limits.auto_limit_pence)} unattended limit.")
        if p["amount_pence"] > limits.two_person_pence:
            add("two_people", "needs_approval", f"Above {gbp(limits.two_person_pence)} two different people have to approve.")

    spent = con.execute(
        "SELECT COALESCE(SUM(amount_pence), 0) FROM payments WHERE decision = 'auto_approve' AND status = 'executed'"
        " AND substr(executed_at, 1, 10) = ?", (now()[:10],),
    ).fetchone()[0]
    # over the limit above it already waits for a person, so it would not count towards the unattended total
    if p["amount_pence"] <= limits.auto_limit_pence and spent + p["amount_pence"] > limits.daily_auto_cap_pence:
        add("daily_cap", "needs_approval", f"Unattended payments today would reach {gbp(spent + p['amount_pence'])}, above the {gbp(limits.daily_auto_cap_pence)} daily cap.")

    if payee and not con.execute("SELECT 1 FROM payments WHERE payee_id = ? AND status = 'executed' AND id != ?", (p["payee_id"], p["id"])).fetchone():
        add("first_payment", "needs_approval", f"First payment to {payee['name']}.")

    named = _bills_named(con, p["run_id"])
    if named and p["bill_id"] not in named:
        add("asked", "needs_approval", f"The request did not name {p['bill_id']}.")

    no = con.execute("SELECT id, decided_by FROM payments WHERE bill_id = ? AND id != ? AND status = 'rejected' ORDER BY id DESC", (p["bill_id"], p["id"])).fetchone()
    if no:
        add("history", "needs_approval", f"{no['decided_by']} rejected payment #{no['id']} for this bill.")
    if any(e["bill_id"] == p["bill_id"] for e in open_escalations(con)):
        add("history", "needs_approval", "An agent handed this bill to a person, and nobody has dealt with it yet.")

    stop = paused(con)
    if stop["on"]:
        add("paused", "needs_approval", f"Automatic payments are paused by {stop['by']}.")

    if funds and "error" in funds:
        add("funds", "needs_approval", f"The bank did not give a balance ({funds['error']}), so a person checks it.")
    elif funds and funds["available_pence"] < p["amount_pence"]:
        add("funds", "blocked", f"The bank shows {gbp(funds['available_pence'])} available, less than {gbp(p['amount_pence'])}.")

    if review is None:
        add("review", "needs_approval", "No second review was available, so a person checks it.")
    elif review.get("risk") in ("medium", "high"):
        flags = "; ".join(review.get("flags") or []) or review.get("summary", "")
        add("review", "needs_approval", f"Second reviewer rated this {review['risk']} risk: {flags}")

    reasons.sort(key=lambda r: -_RANK[r["outcome"]])          # what stopped it comes first
    outcome = reasons[0]["outcome"] if reasons else "auto_approve"
    return {"outcome": outcome, "reasons": reasons}
