"""HTTP API for the desk. Run: uvicorn api:app --port 8000

Agents come in through POST /runs (an instruction) or POST /payments (a direct request, used by the MCP server).
Approve and reject exist only here, for a person. No agent tool reaches them.
"""
import functools
import io
import json
import os
import threading
import zipfile

from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from desk import audit, policy
from desk.agents import run_desk, submit_direct
from desk.bank import bank_from_env
from desk.db import connect, reset, seed
from desk.model import from_env
from desk.schemas import ProposePaymentArgs
from desk.tools import Toolbox

app = FastAPI(title="Agent Payments Desk")
# The web screen runs on another local port. Only local origins may call the desk.
app.add_middleware(CORSMiddleware, allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?", allow_methods=["GET", "POST"], allow_headers=["content-type"])
con = connect(os.environ.get("DESK_DB"))   # DESK_DB lets tests use a throwaway file
seed(con)
tb = Toolbox(con, bank=bank_from_env())
model = from_env()
# ponytail: one global lock around every read and write, so the audit chain can never fork. A run holds it while the
# model thinks. Move to per-run queueing if more than one person uses the desk at once.
lock = threading.RLock()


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


class DecisionIn(BaseModel):
    by: str = Field(min_length=2, max_length=60)
    note: str = Field(default="", max_length=300)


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


@app.get("/bank")
def bank():
    """Asks the bank now, so the screen never calls it connected on the strength of a key being set. Not under the
    desk lock: it can take a second or two and touches no desk data."""
    return tb.bank.balance() if tb.bank else {"source": None}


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
    return [dict(r) for r in rows]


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
        "escalations": con.execute("SELECT COUNT(*) FROM events WHERE type = 'escalated'").fetchone()[0],
        "audit": audit.verify(con),
    }


@app.get("/payments")
@locked
def payments(status: str | None = None):
    ids = con.execute("SELECT id FROM payments WHERE source != 'seed' AND (? IS NULL OR status = ?) ORDER BY id DESC", (status, status)).fetchall()
    return [tb.payment(r["id"]) for r in ids]


@app.get("/payments/{payment_id}")
@locked
def payment(payment_id: int):
    p = tb.payment(payment_id)
    if not p:
        raise HTTPException(404, "payment not found")
    trail = _events("WHERE payment_id = ? OR (run_id IS NOT NULL AND run_id = ?)", (payment_id, p["run_id"]))
    return {**p, "trail": trail[::-1]}


@app.get("/escalations")
@locked
def escalations():
    return _events("WHERE type = 'escalated'", ())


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


@app.post("/reset")
def reset_demo():
    """Wipe and reload the invented data. Demo only."""
    with lock:
        reset(con)
    return {"ok": True}
