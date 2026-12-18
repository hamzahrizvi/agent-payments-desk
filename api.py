"""HTTP API for the desk. Run: uvicorn api:app --port 8000

Agents come in through POST /runs (an instruction) or POST /payments (a direct request, used by the MCP server).
Approve and reject exist only here, for a person. No agent tool reaches them.
"""
import functools
import io
import json
import os
import re
import threading
import zipfile
from collections import Counter
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from typing import Annotated, Literal

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints

from desk import audit, namecheck, policy
from desk.agents import PROMPTS, run_desk, submit_direct
from desk.bank import PlaidError, bank_from_env
from desk.db import connect, reset, seed
from desk.model import from_env
from desk.schemas import TOOLS, ProposePaymentArgs
from desk.tools import Toolbox

app = FastAPI(title="Agent Payments Desk")
# The web screen runs on another local port. CORS only stops another site reading an answer, so a request that says it
# comes from another site is refused outright. There is no sign-in: a program on this machine can still call any route.
LOCAL = r"http://(localhost|127\.0\.0\.1)(:\d+)?"


@app.middleware("http")
async def same_machine_only(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and not re.fullmatch(LOCAL, origin):
        return JSONResponse({"detail": "Only the desk's own screens may call it."}, 403)
    return await call_next(request)


app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])
app.add_middleware(CORSMiddleware, allow_origin_regex=LOCAL, allow_methods=["GET", "POST"], allow_headers=["content-type"])
con = connect(os.environ.get("DESK_DB"))   # DESK_DB lets tests use a throwaway file
seed(con)
tb = Toolbox(con, bank=bank_from_env())
# ponytail: one global lock around every read and write, so the audit chain can never fork. It is let go while a model
# thinks, so the screens, an approval or a pause never wait for a run. One lock per payment if this ever gets busy.
lock = threading.RLock()


class LetGo:
    """The model, with the desk unlocked while it thinks. A run takes the lock once, so one release frees it."""
    def __init__(self, inner):
        self._inner, self.name, self.thinking = inner, inner.name, 0

    def next_turn(self, *args, **kwargs):
        self.thinking += 1
        lock.release()
        try:
            return self._inner.next_turn(*args, **kwargs)
        finally:
            lock.acquire()
            self.thinking -= 1


model = LetGo(from_env())
tb.recover()


def locked(fn):
    """Run a route under the desk lock. The screens load several endpoints at once and they all share one
    SQLite connection, which hands back empty rows when two threads read through it together."""
    @functools.wraps(fn)
    def inner(*args, **kwargs):
        with lock:
            return fn(*args, **kwargs)
    return inner


class RunIn(BaseModel):
    instruction: str = Field(min_length=3, max_length=1000)


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]


class DecisionIn(BaseModel):
    by: Name
    note: str = Field(default="", max_length=300)


class ByIn(BaseModel):
    by: Name


class PauseIn(BaseModel):
    on: bool
    by: Name


class BankIn(BaseModel):
    by: Name
    public_token: str = Field(min_length=8, max_length=200)
    name: str = Field(default="", max_length=80)


class LinkIn(BaseModel):
    repair: bool = False


class DirectIn(ProposePaymentArgs):
    idempotency_key: str = Field(min_length=8, max_length=64)   # required for outside callers


def _events(where: str, args: tuple, limit: int = 500) -> list[dict]:
    rows = con.execute(f"SELECT id, ts, run_id, payment_id, actor, type, payload_json, hash FROM events {where} ORDER BY id DESC LIMIT ?", (*args, limit)).fetchall()
    return [{**dict(r), "payload": json.loads(r["payload_json"])} for r in rows]


@app.get("/health")
@locked
def health():
    return {"ok": True, "model": model.name}


@app.get("/policy")
@locked
def get_policy():
    return {**policy.describe(tb.limits), "model": model.name}


@app.get("/policy/what-if")
@locked
def what_if(auto_limit_pence: int = Query(ge=0, le=1_000_000)):
    """What a different approval limit would have done to the requests already made. Nothing is changed.

    Only the limit moves. What every other rule said at the time is kept, so a payment the reviewer flagged stays held."""
    # ponytail: the daily cap is not replayed, so a much higher limit can look freer than it would be. Replay the day in order if this matters.
    rows = [tb.payment(r["id"]) for r in con.execute("SELECT id FROM payments WHERE source != 'seed' AND decision IN ('auto_approve', 'needs_approval') ORDER BY id")]
    brief = lambda p: {k: p[k] for k in ("id", "bill_id", "payee_name", "amount_pence")}
    would_wait = [brief(p) for p in rows if p["decision"] == "auto_approve" and p["amount_pence"] > auto_limit_pence]
    would_go = [brief(p) for p in rows if p["decision"] == "needs_approval" and p["amount_pence"] <= auto_limit_pence
                and all(r["rule"] == "auto_limit" for r in p["reasons"])]
    alone = sum(p["decision"] == "auto_approve" for p in rows)
    return {"limit_pence": auto_limit_pence, "now_pence": tb.limits.auto_limit_pence, "requests": len(rows), "alone_now": alone,
            "alone_then": alone - len(would_wait) + len(would_go), "would_wait": would_wait, "would_go": would_go}


# ---------- the bank, connected by a person with Plaid Link. None of this runs under the desk lock while Plaid answers. ----------
BANK_SAYS = {"NO_GBP_BALANCE": "That bank showed no current account in pounds.", "NO_BANK_CONNECTED": "No bank is connected."}


@contextmanager
def plaid():
    """A call to Plaid, with whatever goes wrong turned into a sentence. Never the request, which holds the keys."""
    if not tb.bank:
        raise HTTPException(409, "Add Plaid sandbox keys to .env first.")
    try:
        yield tb.bank
    except PlaidError as e:
        raise HTTPException(502, BANK_SAYS.get(str(e), f"The bank refused ({e})."))
    except (httpx.HTTPError, ValueError, LookupError, TypeError, AttributeError):
        raise HTTPException(502, "Plaid did not answer. Try again.")


def _bank_log(by: str, type_: str, name: str) -> dict:
    with lock:
        audit.log(con, f"human:{by}", type_, {"bank": name, "source": tb.bank.name})
    return {"ok": True}


@app.get("/bank")
def bank():
    """Asks the bank now, so the screen never calls it connected on the strength of a key being set. Not under the
    desk lock: it can take a second or two and touches no desk data."""
    if not tb.bank or not tb.bank.linked:
        return {"source": None, "can_connect": bool(tb.bank)}
    b = tb.bank.balance()
    with lock:
        return {**tb.after_sent(b), "can_connect": True}


@app.post("/bank/link-token")
def bank_link_token(body: LinkIn):
    with plaid() as b:
        return {"link_token": b.link_token(body.repair)}


@app.post("/bank/connect")
def bank_connect(body: BankIn):
    with plaid() as b:
        linked = b.connect(body.public_token, body.name.strip() or "Bank")
    return _bank_log(body.by, "bank_connected", linked["name"])


@app.post("/bank/connect-test")
def bank_connect_test(body: ByIn):
    with lock:
        balance = con.execute("SELECT balance_pence FROM account").fetchone()[0]
    with plaid() as b:
        linked = b.connect_test(balance)          # opens with what the desk's own ledger holds, so the two agree
    return _bank_log(body.by, "bank_connected", linked["name"])


@app.post("/bank/{action}")
def bank_change(action: Literal["expire", "reconnected", "disconnect"], body: ByIn):
    with plaid() as b:
        if not b.linked:
            raise PlaidError("NO_BANK_CONNECTED")
        name = b.linked["name"]
        if action == "expire":
            b.expire()
        elif action == "disconnect":
            b.disconnect()
        elif "error" in (got := b.balance()):      # Link said it was repaired: the bank has to agree before it is logged
            raise PlaidError(got["error"])
    return _bank_log(body.by, {"expire": "bank_expired", "reconnected": "bank_reconnected", "disconnect": "bank_disconnected"}[action], name)


@app.get("/bills")
@locked
def bills():
    rows = con.execute(
        "SELECT b.id, b.supplier_name, b.invoice_no, b.amount_pence, b.currency, b.due_date, b.status,"
        " (SELECT p.status FROM payments p WHERE p.bill_id = b.id ORDER BY p.id DESC LIMIT 1) AS last_payment_status"
        " FROM bills b ORDER BY b.id").fetchall()
    return [dict(r) for r in rows]


@app.get("/bills/{bill_id}")
@locked
def bill(bill_id: str):
    """One bill with the supplier record beside it, so a person can compare the bank details by eye."""
    b = con.execute(
        "SELECT b.*, y.name AS payee_name, y.sort_code AS payee_sort_code, y.account_number AS payee_account_number, y.active AS payee_active"
        " FROM bills b LEFT JOIN payees y ON y.id = b.payee_id WHERE b.id = ?", (bill_id,)).fetchone()
    if not b:
        raise HTTPException(404, "bill not found")
    ids = con.execute("SELECT id FROM payments WHERE bill_id = ? ORDER BY id DESC", (bill_id,)).fetchall()
    return {**dict(b), "payments": [tb.payment(r["id"]) for r in ids]}


@app.get("/payees")
@locked
def payees():
    rows = con.execute(
        "SELECT y.id, y.name, y.sort_code, y.account_number, y.active, COUNT(p.id) AS paid_count,"
        " COALESCE(SUM(p.amount_pence), 0) AS paid_pence, MAX(p.executed_at) AS last_paid,"
        " (SELECT COUNT(*) FROM bills b WHERE b.payee_id = y.id AND b.status = 'unpaid') AS open_bills"
        " FROM payees y LEFT JOIN payments p ON p.payee_id = y.id AND p.status = 'executed' GROUP BY y.id ORDER BY y.name").fetchall()
    return [{**dict(r), "name_check": namecheck.check(r["sort_code"], r["account_number"], r["name"])} for r in rows]


@app.get("/metrics")
@locked
def metrics():
    counts = {r["status"]: r["n"] for r in con.execute("SELECT status, COUNT(*) AS n FROM payments WHERE source != 'seed' GROUP BY status")}
    return {
        "balance_pence": con.execute("SELECT balance_pence FROM account").fetchone()[0],
        "account_name": con.execute("SELECT name FROM account").fetchone()[0],
        "waiting_pence": con.execute("SELECT COALESCE(SUM(amount_pence), 0) FROM payments WHERE status = 'pending_approval'").fetchone()[0],
        "spend": [dict(r) for r in con.execute(
            "SELECT y.name, SUM(p.amount_pence) AS pence FROM payments p JOIN payees y ON y.id = p.payee_id"
            " WHERE p.status = 'executed' GROUP BY y.id ORDER BY pence DESC LIMIT 5")],
        "payments": counts,
        "escalations": len(_open_escalations()),
        "bank": tb.bank.linked["name"] if tb.bank and tb.bank.linked else None,
        "paused": policy.paused(con),
        "agents_off": policy.switched_off(con),
        "audit": audit.verify(con),
    }


@app.get("/payments")
@locked
def payments(status: str | None = None):
    ids = con.execute("SELECT id FROM payments WHERE source != 'seed' AND (? IS NULL OR status = ?) ORDER BY id DESC", (status, status)).fetchall()
    out = [tb.payment(r["id"]) for r in ids]
    return [{**p, "evidence": _evidence(p)} if p["status"] == "pending_approval" else p for p in out]


def _evidence(p: dict) -> dict:
    """What a person needs beside them to decide: what this supplier is usually paid, and both sets of bank details."""
    past = con.execute("SELECT COUNT(*) AS n, MIN(amount_pence) AS low, MAX(amount_pence) AS high FROM payments WHERE payee_id = ? AND status = 'executed'", (p["payee_id"],)).fetchone()
    bank = con.execute("SELECT b.sort_code AS invoice_sort_code, b.account_number AS invoice_account_number, y.sort_code, y.account_number"
                       " FROM bills b, payees y WHERE b.id = ? AND y.id = ?", (p["bill_id"], p["payee_id"])).fetchone()
    out = {**dict(past), **(dict(bank) if bank else {})}
    if bank and p["payee_name"]:        # simulated: whose name each account is held in
        out["name_check"] = namecheck.check(bank["sort_code"], bank["account_number"], p["payee_name"])
        if (bank["invoice_sort_code"], bank["invoice_account_number"]) != (bank["sort_code"], bank["account_number"]):
            out["invoice_name_check"] = namecheck.check(bank["invoice_sort_code"], bank["invoice_account_number"], p["payee_name"])
    return out


@app.get("/payments/{payment_id}")
@locked
def payment(payment_id: int):
    p = tb.payment(payment_id)
    if not p:
        raise HTTPException(404, "payment not found")
    # this payment's own entries, plus the run's that belong to no payment; reads of other bills in the same run stay out
    trail = [e for e in _events("WHERE payment_id = ? OR (run_id IS NOT NULL AND run_id = ? AND payment_id IS NULL)", (payment_id, p["run_id"]))
             if _about(e, p)]
    return {**p, "trail": trail[::-1]}


def _about(e: dict, p: dict) -> bool:
    args = e["payload"].get("args")
    if e["payment_id"] or not isinstance(args, dict):
        return True
    return args.get("bill_id") in (None, p["bill_id"]) and args.get("payee_id") in (None, p["payee_id"])


def _open_escalations() -> list[dict]:
    still = {e["id"] for e in policy.open_escalations(con)}
    return [e for e in _events("WHERE type = 'escalated'", ()) if e["id"] in still]


@app.get("/escalations")
@locked
def escalations():
    """What agents handed to a person and nobody has dealt with yet."""
    return _open_escalations()


@app.post("/escalations/{event_id}/close")
@locked
def close_escalation(event_id: int, body: DecisionIn):
    e = next((e for e in _open_escalations() if e["id"] == event_id), None)
    if not e:
        raise HTTPException(404, "nothing open with that number")
    audit.log(con, f"human:{body.by}", "escalation_closed", {"event_id": event_id, "note": body.note}, e["run_id"])
    return {"ok": True}


@app.post("/pause")
@locked
def pause(body: PauseIn):
    return tb.set_paused(body.on, body.by)


class AgentIn(BaseModel):
    on: bool
    by: Name


@app.post("/agents/{agent}")
@locked
def switch_agent(agent: Literal["requester", "external_agent"], body: AgentIn):
    return tb.set_agent(agent, body.on, body.by)


def _pct(sorted_values: list[int], q: float) -> int | None:
    return sorted_values[min(len(sorted_values) - 1, round(q * (len(sorted_values) - 1)))] if sorted_values else None


@app.get("/monitor")
@locked
def monitor():
    """Ongoing monitoring, worked out from the audit log and the payments table every time it is asked for."""
    pays = [tb.payment(r["id"]) for r in con.execute("SELECT id FROM payments WHERE source != 'seed' ORDER BY id")]
    events = _events("", (), 1_000_000)[::-1]
    decided_at = {e["payment_id"]: e["ts"] for e in events if e["type"] == "decision"}
    human = [e for e in events if e["type"] in ("approved", "rejected")]
    secs = sorted(int((datetime.fromisoformat(e["ts"]) - datetime.fromisoformat(decided_at[e["payment_id"]])).total_seconds())
                  for e in human if e["payment_id"] in decided_at)
    flagged = [p for p in pays if (p["review"] or {}).get("risk") in ("medium", "high") and p["decided_by"] and p["status"] in ("executed", "rejected")]
    runs = [e["payload"] for e in events if e["type"] == "run_finished"]
    ms, tokens = sorted(int(r["ms"]) for r in runs if r.get("ms")), sorted(int(r["tokens"]) for r in runs if r.get("tokens"))
    reviews = [e for e in events if e["actor"] == "reviewer"]
    off, paused_at = policy.switched_off(con), [e["ts"] for e in events if e["type"] == "paused"]
    fired = Counter(r["rule"] for p in pays for r in p["reasons"])

    def asked_by(source: str) -> dict:
        mine = [p for p in pays if p["source"] == source]
        return {"requests": len(mine), **{k: sum(p["decision"] == d for p in mine) for k, d in (("alone", "auto_approve"), ("held", "needs_approval"), ("stopped", "blocked"))},
                "off_by": off.get(source)}

    return {
        "requests": len(pays),
        "alone": sum(p["decision"] == "auto_approve" for p in pays),
        "held": sum(p["decision"] == "needs_approval" for p in pays),
        "stopped": sum(p["decision"] == "blocked" for p in pays),
        "handed_over": sum(e["type"] == "escalated" for e in events),
        "people": {"approved": sum(e["type"] == "approved" for e in human), "rejected": sum(e["type"] == "rejected" for e in human),
                   "median_seconds": _pct(secs, 0.5),
                   "flagged": len(flagged), "flagged_then_approved": sum(p["status"] == "executed" for p in flagged)},
        "runs": {"n": len(runs), "ms_median": _pct(ms, 0.5), "ms_p95": _pct(ms, 0.95), "tokens_median": _pct(tokens, 0.5), "tokens_total": sum(tokens)},
        "rules": [{"rule": k, "n": n} for k, n in fired.most_common()],
        "pause_last_tested": paused_at[-1] if paused_at else None,
        "audit": audit.verify(con),
        "agents": [
            {"id": "requester", "name": "Agent", "role": "Reads the bill and asks for the payment", "model": model.name, "prompt": PROMPTS["requester"],
             "tools": sorted(TOOLS), **asked_by("requester")},
            {"id": "reviewer", "name": "Reviewer", "role": "Rates every request. Can only make the decision stricter", "model": model.name, "prompt": PROMPTS["reviewer"],
             "tools": ["submit_review"], "requests": len(reviews), "failed": sum(e["type"] != "review" for e in reviews),
             **{k: sum(e["payload"].get("risk") == k for e in reviews) for k in ("low", "medium", "high")}},
            {"id": "external_agent", "name": "Outside agent", "role": "Another program asking over MCP", "model": None, "prompt": None,
             "tools": ["request_payment", "payment_status", "list_pending"], **asked_by("external_agent")},
        ],
    }


RUNS = Path(__file__).resolve().parent / "eval" / "runs"
CASES = RUNS.parent / "cases.jsonl"


@app.get("/evals")
def evals():
    """The saved eval runs, newest first, exactly as the runner wrote them, with each case's instruction beside its result."""
    cases = {c["id"]: c for c in map(json.loads, filter(str.strip, CASES.read_text(encoding="utf8").splitlines()))}
    out = []
    for f in sorted(RUNS.glob("*.json"), reverse=True):
        r = json.loads(f.read_text(encoding="utf8"))
        out.append({**r, "file": f.name, "cases": [{**c, "instruction": cases.get(c["id"], {}).get("instruction", ""), "expected": cases.get(c["id"], {}).get("bills", {})} for c in r["cases"]]})
    return out


@app.get("/audit")
@locked
def audit_log(limit: int = 200):
    return {"verify": audit.verify(con), "events": _events("", (), min(limit, 1000))}


@app.get("/audit/verify")
@locked
def audit_verify():
    return audit.verify(con)


@app.post("/runs")
def run(body: RunIn):
    with lock:
        out = run_desk(body.instruction, model, tb)
    return {**out, "trail": _events("WHERE run_id = ?", (out["run_id"],))[::-1]}   # the steps, for the screen to replay


@app.post("/payments")
def request_payment(body: DirectIn):
    with lock:
        return submit_direct(body.model_dump(), model, tb)


@app.post("/payments/{payment_id}/approve")
def approve(payment_id: int, body: DecisionIn):
    with lock:
        out = tb.approve(payment_id, body.by, body.note)
    if out.get("error") == "note_required":
        raise HTTPException(422, "Say how you confirmed the new bank details, then approve.")
    if out.get("error") == "second_person_required":
        raise HTTPException(409, "You gave the first approval. A second person has to give the next one.")
    if out.get("error"):
        raise HTTPException(404, out["error"])
    return out


@app.post("/payments/{payment_id}/reject")
def reject(payment_id: int, body: DecisionIn):
    with lock:
        out = tb.reject(payment_id, body.by, body.note)
    if out.get("error"):
        raise HTTPException(404, out["error"])
    return out


@app.get("/export")
@locked
def export():
    """Everything a reviewer would ask for, in one zip: the full log, its integrity check, the payments and the rules."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("audit_log.jsonl", "\n".join(json.dumps(e, ensure_ascii=False) for e in _events("", (), 1_000_000)[::-1]))
        z.writestr("audit_check.json", json.dumps(audit.verify(con), indent=1))
        z.writestr("payments.json", json.dumps(payments(), indent=1, ensure_ascii=False))
        z.writestr("rules.json", json.dumps(get_policy(), indent=1, ensure_ascii=False))
    return Response(buf.getvalue(), media_type="application/zip", headers={"content-disposition": 'attachment; filename="payments-desk-logs.zip"'})


# What waits for a person after a reset: one just over the approval limit, a large one, and new bank details. The newest
# shows first on Approvals, so the one worth talking about goes last. The rules
# hold all three whatever the reviewer says, so none of them can be paid by the reset itself.
WAITING = ["BILL-0017", "BILL-0011", "BILL-0008"]


@app.post("/reset")
def reset_demo(body: ByIn):
    """Wipe and reload the invented data, then ask for a few payments so there is something to approve. They come in as
    an outside agent's requests, through the same review and rules as any other. The log opens by saying what it replaced."""
    with lock:
        if model.thinking:
            raise HTTPException(409, "The agent is still working. Try again when it has finished.")
        stop, off = policy.paused(con), policy.switched_off(con)
        last = con.execute("SELECT hash FROM events ORDER BY id DESC LIMIT 1").fetchone()
        before = {"entries_removed": con.execute("SELECT COUNT(*) FROM events").fetchone()[0], "last_hash": last["hash"] if last else None}
        reset(con)
        audit.log(con, f"human:{body.by}", "data_reset", before)
        if stop["on"]:                      # a reset must not quietly switch automatic payments back on
            tb.set_paused(True, stop["by"])
        for agent, who in off.items():      # nor switch an agent back on
            tb.set_agent(agent, False, who)
        for b in [dict(con.execute("SELECT * FROM bills WHERE id = ?", (i,)).fetchone()) for i in WAITING]:
            submit_direct({"bill_id": b["id"], "payee_id": b["payee_id"], "amount_pence": b["amount_pence"], "currency": b["currency"],
                           "reason": f"Invoice {b['invoice_no']} is due.", "idempotency_key": f"reset-{b['id']}"}, model, tb)
    return {"ok": True, "waiting": len(WAITING)}
